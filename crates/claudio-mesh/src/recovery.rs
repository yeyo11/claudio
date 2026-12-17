//! The recovery file: the person key sealed with a passphrase.
//!
//! Argon2id derives a 256-bit key from the passphrase and a random salt; XChaCha20-Poly1305 seals
//! the person key, the device list known at export time and the address book (hints, so a
//! recovered device can find the others). The header (format, person id and name, KDF parameters,
//! salt) is the AEAD's associated data, so a header edited by hand makes opening fail. The file is
//! JSON so a person can see whose key it is without the passphrase.
//!
//! Why not age's scrypt recipient: age is the plan's choice for encrypting operations to members'
//! X25519 keys (§7.4), not for passwords. Its scrypt stanza fixes r = 8, p = 1 and its readers cap
//! the work factor, while Argon2id (RFC 9106, OWASP's first choice) lets us set the memory cost,
//! the dimension that hurts GPU and ASIC guessing. Two small RustCrypto crates do it with no
//! dependency the daemon would not otherwise carry.

use anyhow::{Context, Result, anyhow, bail};
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::devlist::Entry;
use crate::keys::{now_ms, pk_hex, random_bytes, signed_msg, sk_from_hex, sk_hex};
use crate::state::KnownAddrs;

pub const FORMAT: &str = "claudio-mesh-recovery";
pub const MIN_PASSPHRASE_CHARS: usize = 12;

/// RFC 9106's second recommended option: 64 MiB, 3 passes, one lane.
pub const DEFAULT_KDF: Kdf = Kdf { m_kib: 64 * 1024, t: 3, p: 1 };
/// What a file may ask of us when it is opened: a crafted file must not exhaust the machine.
const MAX_M_KIB: u32 = 1024 * 1024;
const MAX_T: u32 = 16;
const MAX_P: u32 = 8;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Kdf {
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryFile {
    pub format: String,
    pub v: u32,
    pub person: String,
    pub person_name: String,
    pub created_ms: u64,
    pub kdf: String,
    pub kdf_params: Kdf,
    pub salt: String,
    pub cipher: String,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Serialize)]
struct Header<'a> {
    format: &'a str,
    v: u32,
    person: &'a str,
    person_name: &'a str,
    created_ms: u64,
    kdf: &'a str,
    kdf_params: Kdf,
    salt: &'a str,
    cipher: &'a str,
}

/// What the passphrase protects.
#[derive(Serialize, Deserialize)]
struct Sealed {
    person_key: String,
    entries: Vec<Entry>,
    #[serde(default)]
    known: Vec<(String, KnownAddrs)>,
}

pub struct Recovered {
    pub person_key: SecretKey,
    pub person_name: String,
    pub entries: Vec<Entry>,
    pub known: Vec<(String, KnownAddrs)>,
}

/// Never prints the key.
impl std::fmt::Debug for Recovered {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.debug_struct("Recovered")
            .field("person", &pk_hex(&self.person_key.public()))
            .field("person_name", &self.person_name)
            .field("entries", &self.entries.len())
            .finish()
    }
}

impl RecoveryFile {
    fn aad(&self) -> Vec<u8> {
        signed_msg(
            "claudio-mesh/recovery-file",
            &Header {
                format: &self.format,
                v: self.v,
                person: &self.person,
                person_name: &self.person_name,
                created_ms: self.created_ms,
                kdf: &self.kdf,
                kdf_params: self.kdf_params,
                salt: &self.salt,
                cipher: &self.cipher,
            },
        )
    }
}

/// The key and every plaintext buffer below are wiped when dropped, so the person key does not
/// linger in freed memory after an export or a recovery.
fn derive(passphrase: &str, salt: &[u8], kdf: Kdf) -> Result<Zeroizing<[u8; 32]>> {
    let params = Params::new(kdf.m_kib, kdf.t, kdf.p, Some(32)).map_err(|e| anyhow!("{e}"))?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, &mut *key)
        .map_err(|e| anyhow!("argon2id: {e}"))?;
    Ok(key)
}

pub fn check_passphrase(passphrase: &str) -> Result<()> {
    if passphrase.chars().count() < MIN_PASSPHRASE_CHARS {
        bail!("a recovery passphrase has at least {MIN_PASSPHRASE_CHARS} characters");
    }
    Ok(())
}

pub fn seal(
    person: &SecretKey,
    person_name: &str,
    entries: Vec<Entry>,
    known: Vec<(String, KnownAddrs)>,
    passphrase: &str,
    kdf: Kdf,
) -> Result<String> {
    check_passphrase(passphrase)?;
    let salt = random_bytes::<16>();
    let nonce = random_bytes::<24>();
    let mut file = RecoveryFile {
        format: FORMAT.into(),
        v: 1,
        person: pk_hex(&person.public()),
        person_name: person_name.to_string(),
        created_ms: now_ms(),
        kdf: "argon2id".into(),
        kdf_params: kdf,
        salt: hex::encode(salt),
        cipher: "xchacha20poly1305".into(),
        nonce: hex::encode(nonce),
        ciphertext: String::new(),
    };
    let key = derive(passphrase, &salt, kdf)?;
    let mut plain = Sealed { person_key: sk_hex(person), entries, known };
    let body = serde_json::to_vec(&plain);
    plain.person_key.zeroize();
    let body = Zeroizing::new(body?);
    let aad = file.aad();
    let sealed = XChaCha20Poly1305::new_from_slice(&key[..])
        .map_err(|_| anyhow!("a key of the wrong length"))?
        .encrypt(&XNonce::from(nonce), Payload { msg: &body, aad: &aad })
        .map_err(|_| anyhow!("sealing failed"))?;
    file.ciphertext = hex::encode(sealed);
    Ok(serde_json::to_string_pretty(&file)?)
}

pub fn open(text: &str, passphrase: &str) -> Result<Recovered> {
    let file: RecoveryFile = serde_json::from_str(text).context("not a recovery file")?;
    if file.format != FORMAT || file.v != 1 {
        bail!("not a recovery file of this version");
    }
    if file.kdf != "argon2id" || file.cipher != "xchacha20poly1305" {
        bail!("unknown key derivation or cipher");
    }
    let k = file.kdf_params;
    if k.m_kib > MAX_M_KIB || k.t > MAX_T || k.p > MAX_P {
        bail!("the file asks for more work than this daemon allows");
    }
    let salt = hex::decode(&file.salt).context("salt")?;
    let nonce: [u8; 24] = hex::decode(&file.nonce)
        .context("nonce")?
        .try_into()
        .map_err(|_| anyhow!("nonce is not 24 bytes"))?;
    let ciphertext = hex::decode(&file.ciphertext).context("ciphertext")?;
    let key = derive(passphrase, &salt, k)?;
    let aad = file.aad();
    let body = Zeroizing::new(
        XChaCha20Poly1305::new_from_slice(&key[..])
            .map_err(|_| anyhow!("a key of the wrong length"))?
            .decrypt(&XNonce::from(nonce), Payload { msg: &ciphertext, aad: &aad })
            .map_err(|_| anyhow!("wrong passphrase, or the file was changed"))?,
    );
    let mut sealed: Sealed = serde_json::from_slice(&body)?;
    let person_key = sk_from_hex(&sealed.person_key);
    sealed.person_key.zeroize();
    let person_key = person_key?;
    if pk_hex(&person_key.public()) != file.person {
        bail!("the sealed key is not the person the file names");
    }
    Ok(Recovered { person_key, person_name: file.person_name, entries: sealed.entries, known: sealed.known })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::devlist::DeviceList;
    use crate::keys::DeviceCert;

    /// Small parameters: the format is what is tested here, not Argon2's cost
    const FAST: Kdf = Kdf { m_kib: 64, t: 1, p: 1 };

    fn person() -> (SecretKey, DeviceList) {
        let jose = SecretKey::generate();
        let cert = DeviceCert::issue(&jose, &SecretKey::generate().public(), "PC-Yeyo");
        let list = DeviceList::genesis(&jose, "Jose", cert).unwrap();
        (jose, list)
    }

    #[test]
    fn seals_and_opens_with_the_passphrase() {
        let (jose, list) = person();
        let text = seal(&jose, "Jose", list.entries(), vec![], "correct horse battery", FAST).unwrap();
        // The secret never shows in the file
        assert!(!text.contains(&sk_hex(&jose)));
        assert!(text.contains(&pk_hex(&jose.public())));
        let r = open(&text, "correct horse battery").unwrap();
        assert_eq!(pk_hex(&r.person_key.public()), pk_hex(&jose.public()));
        assert_eq!(r.person_name, "Jose");
        assert_eq!(DeviceList::from_entries(list.person(), r.entries).unwrap().view(), list.view());
    }

    #[test]
    fn a_wrong_passphrase_or_an_edited_header_fails() {
        let (jose, list) = person();
        let text = seal(&jose, "Jose", list.entries(), vec![], "correct horse battery", FAST).unwrap();
        assert!(open(&text, "correct horse batterY").unwrap_err().to_string().contains("passphrase"));
        let edited = text.replace("\"Jose\"", "\"Mallory\"");
        assert!(open(&edited, "correct horse battery").is_err());
    }

    #[test]
    fn short_passphrases_and_greedy_files_are_refused() {
        let (jose, list) = person();
        assert!(seal(&jose, "Jose", list.entries(), vec![], "short", FAST).is_err());
        let text = seal(&jose, "Jose", vec![], vec![], "correct horse battery", FAST).unwrap();
        let mut file: RecoveryFile = serde_json::from_str(&text).unwrap();
        file.kdf_params.m_kib = 64 * 1024 * 1024;
        let greedy = serde_json::to_string(&file).unwrap();
        assert!(open(&greedy, "correct horse battery").unwrap_err().to_string().contains("more work"));
    }

    #[test]
    fn the_default_parameters_are_rfc_9106s() {
        assert_eq!(DEFAULT_KDF, Kdf { m_kib: 65536, t: 3, p: 1 });
    }
}
