//! The person key at rest: sealed in the data directory, opened only to sign what the person
//! confirmed on this device (`docs/decisions/mesh-person-key-sealed.md`).
//!
//! `person-key.json` holds the person key sealed with XChaCha20-Poly1305 under a random 256-bit
//! **wrap key**. The daemon never keeps the wrap key: it hands a new one to the core once
//! (`identity.readKeys`), the core keeps it in its vault (sealed there under the vault's key: the
//! operating system's keyring on the desktop, `CLAUDIO_SECRET_KEY` or `secret.key` on a server), and
//! sends it back only with a confirmation (`signing.confirm`). The daemon then opens the file, signs
//! and drops the key, which wipes itself (`iroh::SecretKey` zeroizes on drop).
//!
//! The header (format, version, person, device, cipher) is the AEAD's associated data, so a file
//! moved to another device or edited by hand does not open.

use anyhow::{Context, Result, anyhow, bail};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use iroh::SecretKey;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::keys::{pk_hex, random_bytes, signed_msg};

pub const FILE: &str = "person-key.json";
pub const FORMAT: &str = "claudio-mesh-person-key";

/// The key that opens `person-key.json`; wiped when dropped.
pub type WrapKey = Zeroizing<[u8; 32]>;

pub fn new_wrap_key() -> WrapKey {
    Zeroizing::new(random_bytes::<32>())
}

pub fn wrap_key_hex(k: &WrapKey) -> String {
    hex::encode(&k[..])
}

pub fn wrap_key_from_hex(s: &str) -> Result<WrapKey> {
    let bytes = Zeroizing::new(hex::decode(s.trim()).context("the wrap key is not hex")?);
    let key: [u8; 32] = bytes.as_slice().try_into().map_err(|_| anyhow!("the wrap key is not 32 bytes"))?;
    Ok(Zeroizing::new(key))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SealedPersonKey {
    pub format: String,
    pub v: u32,
    /// The person's public id, readable without the wrap key
    pub person: String,
    /// The device this file belongs to: a copy on another device does not open
    pub device: String,
    pub cipher: String,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Serialize)]
struct Header<'a> {
    format: &'a str,
    v: u32,
    person: &'a str,
    device: &'a str,
    cipher: &'a str,
}

impl SealedPersonKey {
    fn aad(&self) -> Vec<u8> {
        signed_msg(
            "claudio-mesh/person-key",
            &Header {
                format: &self.format,
                v: self.v,
                person: &self.person,
                device: &self.device,
                cipher: &self.cipher,
            },
        )
    }

    /// Seals `person` for `device` under `wrap`.
    pub fn seal(person: &SecretKey, device: &str, wrap: &WrapKey) -> Result<Self> {
        let nonce = random_bytes::<24>();
        let mut file = SealedPersonKey {
            format: FORMAT.into(),
            v: 1,
            person: pk_hex(&person.public()),
            device: device.to_string(),
            cipher: "xchacha20poly1305".into(),
            nonce: hex::encode(nonce),
            ciphertext: String::new(),
        };
        let plain = Zeroizing::new(person.to_bytes());
        let aad = file.aad();
        let sealed = XChaCha20Poly1305::new_from_slice(&wrap[..])
            .map_err(|_| anyhow!("a key of the wrong length"))?
            .encrypt(&XNonce::from(nonce), Payload { msg: &plain[..], aad: &aad })
            .map_err(|_| anyhow!("sealing the person key failed"))?;
        file.ciphertext = hex::encode(sealed);
        Ok(file)
    }

    /// Opens the person key; fails for another wrap key, another device or an edited file.
    pub fn open(&self, device: &str, wrap: &WrapKey) -> Result<SecretKey> {
        if self.format != FORMAT || self.v != 1 || self.cipher != "xchacha20poly1305" {
            bail!("not a sealed person key of this version");
        }
        if self.device != device {
            bail!("the sealed person key belongs to another device");
        }
        let nonce: [u8; 24] = hex::decode(&self.nonce)
            .context("nonce")?
            .try_into()
            .map_err(|_| anyhow!("nonce is not 24 bytes"))?;
        let ciphertext = hex::decode(&self.ciphertext).context("ciphertext")?;
        let aad = self.aad();
        let plain = Zeroizing::new(
            XChaCha20Poly1305::new_from_slice(&wrap[..])
                .map_err(|_| anyhow!("a key of the wrong length"))?
                .decrypt(&XNonce::from(nonce), Payload { msg: &ciphertext, aad: &aad })
                .map_err(|_| anyhow!("the wrap key does not open the sealed person key"))?,
        );
        let bytes: Zeroizing<[u8; 32]> = Zeroizing::new(
            plain.as_slice().try_into().map_err(|_| anyhow!("the sealed person key is not 32 bytes"))?,
        );
        let sk = SecretKey::from_bytes(&bytes);
        if pk_hex(&sk.public()) != self.person {
            bail!("the sealed key is not the person the file names");
        }
        Ok(sk)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::sk_hex;

    #[test]
    fn seals_and_opens_only_with_its_wrap_key_on_its_device() {
        let person = SecretKey::generate();
        let wrap = new_wrap_key();
        let sealed = SealedPersonKey::seal(&person, "dev-a", &wrap).unwrap();
        let json = serde_json::to_string(&sealed).unwrap();
        // The secret never shows in the file, in hex or as the wrap key
        assert!(!json.contains(&sk_hex(&person)));
        assert!(!json.contains(&wrap_key_hex(&wrap)));
        assert!(json.contains(&pk_hex(&person.public())));
        let opened = sealed.open("dev-a", &wrap).unwrap();
        assert_eq!(sk_hex(&opened), sk_hex(&person));
        assert!(sealed.open("dev-a", &new_wrap_key()).is_err());
        assert!(sealed.open("dev-b", &wrap).is_err());
    }

    #[test]
    fn an_edited_header_does_not_open() {
        let person = SecretKey::generate();
        let wrap = new_wrap_key();
        let sealed = SealedPersonKey::seal(&person, "dev-a", &wrap).unwrap();
        let moved = SealedPersonKey { device: "dev-b".into(), ..sealed.clone() };
        assert!(moved.open("dev-b", &wrap).is_err());
        let other = SealedPersonKey { person: pk_hex(&SecretKey::generate().public()), ..sealed };
        assert!(other.open("dev-a", &wrap).is_err());
    }

    #[test]
    fn wrap_keys_round_trip_in_hex() {
        let wrap = new_wrap_key();
        assert_eq!(*wrap_key_from_hex(&wrap_key_hex(&wrap)).unwrap(), *wrap);
        assert!(wrap_key_from_hex("00").is_err());
        assert!(wrap_key_from_hex("zz").is_err());
    }
}
