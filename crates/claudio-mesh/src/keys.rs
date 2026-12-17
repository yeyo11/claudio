//! Keys, signatures and device certificates.
//!
//! A person and each of their devices hold an Ed25519 key; a device's key is also its iroh
//! endpoint key, so the QUIC handshake proves it. Every signature covers a version byte, a domain
//! string and the postcard encoding of the signed fields, so a signature made for one kind of
//! object can never be replayed as another. Keys, hashes and signatures are hex in JSON (the RPC
//! and the state file) and raw bytes in postcard (the wire).

use anyhow::{Context, Result, anyhow, bail};
use iroh::{PublicKey, SecretKey, Signature};
use serde::{Deserialize, Serialize};

/// First byte of every signed message: the encoding's version.
pub const ENC_VERSION: u8 = 1;
/// Version of the certificate and device-list formats.
pub const FORMAT_VERSION: u32 = 1;

/// Hex in human-readable formats (JSON), raw bytes in binary ones (postcard).
pub mod hexb {
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    pub fn serialize<S: Serializer>(v: &str, s: S) -> Result<S::Ok, S::Error> {
        if s.is_human_readable() {
            s.serialize_str(v)
        } else {
            let bytes = hex::decode(v).map_err(serde::ser::Error::custom)?;
            s.serialize_bytes(&bytes)
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
        if d.is_human_readable() {
            let s = String::deserialize(d)?;
            hex::decode(&s).map_err(D::Error::custom)?;
            return Ok(s.to_ascii_lowercase());
        }
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = Vec<u8>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("bytes")
            }
            fn visit_bytes<E: Error>(self, v: &[u8]) -> Result<Vec<u8>, E> {
                Ok(v.to_vec())
            }
            fn visit_borrowed_bytes<E: Error>(self, v: &'de [u8]) -> Result<Vec<u8>, E> {
                Ok(v.to_vec())
            }
            fn visit_byte_buf<E: Error>(self, v: Vec<u8>) -> Result<Vec<u8>, E> {
                Ok(v)
            }
        }
        Ok(hex::encode(d.deserialize_byte_buf(V)?))
    }
}

/// The same as [`hexb`] for a list.
pub mod hexb_vec {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    #[derive(Serialize, Deserialize)]
    struct H(#[serde(with = "super::hexb")] String);

    pub fn serialize<S: Serializer>(v: &[String], s: S) -> Result<S::Ok, S::Error> {
        let items: Vec<H> = v.iter().map(|x| H(x.clone())).collect();
        items.serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
        Ok(Vec::<H>::deserialize(d)?.into_iter().map(|h| h.0).collect())
    }
}

/// Version byte, domain, a zero, then postcard: what every signature and hash covers.
pub fn signed_msg<T: Serialize>(domain: &str, v: &T) -> Vec<u8> {
    let mut out = vec![ENC_VERSION];
    out.extend_from_slice(domain.as_bytes());
    out.push(0);
    postcard::to_extend(v, out).expect("postcard encodes every type of this crate")
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).expect("the operating system's random source works");
    out
}

pub fn pk_hex(pk: &PublicKey) -> String {
    hex::encode(pk.as_bytes())
}

pub fn pk_from_hex(s: &str) -> Result<PublicKey> {
    let bytes: [u8; 32] = hex::decode(s.trim())
        .context("public key is not hex")?
        .try_into()
        .map_err(|_| anyhow!("public key is not 32 bytes"))?;
    PublicKey::from_bytes(&bytes).map_err(|e| anyhow!("bad public key: {e}"))
}

pub fn sk_hex(sk: &SecretKey) -> String {
    hex::encode(sk.to_bytes())
}

pub fn sk_from_hex(s: &str) -> Result<SecretKey> {
    let bytes: [u8; 32] = hex::decode(s.trim())
        .context("secret key is not hex")?
        .try_into()
        .map_err(|_| anyhow!("secret key is not 32 bytes"))?;
    Ok(SecretKey::from_bytes(&bytes))
}

pub fn sign<T: Serialize>(sk: &SecretKey, domain: &str, v: &T) -> String {
    hex::encode(sk.sign(&signed_msg(domain, v)).to_bytes())
}

pub fn verify<T: Serialize>(signer_hex: &str, domain: &str, v: &T, sig_hex: &str) -> Result<()> {
    let pk = pk_from_hex(signer_hex)?;
    let sig: [u8; 64] = hex::decode(sig_hex)
        .context("signature is not hex")?
        .try_into()
        .map_err(|_| anyhow!("signature is not 64 bytes"))?;
    pk.verify(&signed_msg(domain, v), &Signature::from_bytes(&sig))
        .map_err(|_| anyhow!("signature does not verify"))
}

/// A device or person name as a person typed it: trimmed, 1 to 64 characters, no control ones.
pub fn check_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        bail!("a name has 1 to 64 characters");
    }
    if name.chars().any(char::is_control) {
        bail!("a name has no control characters");
    }
    Ok(name.to_string())
}

/// "This device is <person>'s": the device key signed by the person key.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCert {
    pub v: u32,
    #[serde(with = "hexb")]
    pub person: String,
    #[serde(with = "hexb")]
    pub device: String,
    /// The name at enrolment; later names come from the device list's rename entries.
    pub device_name: String,
    pub issued_ms: u64,
    #[serde(with = "hexb")]
    pub sig: String,
}

#[derive(Serialize)]
struct CertBody<'a> {
    v: u32,
    person: &'a [u8],
    device: &'a [u8],
    device_name: &'a str,
    issued_ms: u64,
}

const CERT_DOMAIN: &str = "claudio-mesh/device-cert";

impl DeviceCert {
    fn with_body<R>(&self, f: impl FnOnce(&CertBody) -> R) -> Result<R> {
        let person = hex::decode(&self.person)?;
        let device = hex::decode(&self.device)?;
        Ok(f(&CertBody {
            v: self.v,
            person: &person,
            device: &device,
            device_name: &self.device_name,
            issued_ms: self.issued_ms,
        }))
    }

    pub fn issue(person: &SecretKey, device: &PublicKey, device_name: &str) -> Self {
        let mut cert = DeviceCert {
            v: FORMAT_VERSION,
            person: pk_hex(&person.public()),
            device: pk_hex(device),
            device_name: device_name.to_string(),
            issued_ms: now_ms(),
            sig: String::new(),
        };
        cert.sig = cert.with_body(|b| sign(person, CERT_DOMAIN, b)).expect("hex this function wrote");
        cert
    }

    pub fn verify(&self) -> Result<()> {
        if self.v != FORMAT_VERSION {
            bail!("device certificate of version {}", self.v);
        }
        self.with_body(|b| verify(&self.person, CERT_DOMAIN, b, &self.sig))?.context("device certificate")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_certificate_verifies_and_any_change_breaks_it() {
        let person = SecretKey::generate();
        let device = SecretKey::generate().public();
        let cert = DeviceCert::issue(&person, &device, "PC-Yeyo");
        cert.verify().unwrap();
        let mut renamed = cert.clone();
        renamed.device_name = "PC-Evil".into();
        assert!(renamed.verify().is_err());
        let mut moved = cert.clone();
        moved.device = pk_hex(&SecretKey::generate().public());
        assert!(moved.verify().is_err());
        let mut other_person = cert.clone();
        other_person.person = pk_hex(&SecretKey::generate().public());
        assert!(other_person.verify().is_err());
    }

    #[test]
    fn a_certificate_round_trips_in_json_and_postcard() {
        let cert = DeviceCert::issue(&SecretKey::generate(), &SecretKey::generate().public(), "a");
        let json = serde_json::to_string(&cert).unwrap();
        assert!(json.contains("\"deviceName\":\"a\""));
        assert_eq!(serde_json::from_str::<DeviceCert>(&json).unwrap(), cert);
        let bin = postcard::to_allocvec(&cert).unwrap();
        // Raw bytes on the wire: two keys and a signature dominate
        assert!(bin.len() < 32 + 32 + 64 + 20);
        assert_eq!(postcard::from_bytes::<DeviceCert>(&bin).unwrap(), cert);
    }

    #[test]
    fn a_signature_for_one_domain_does_not_verify_for_another() {
        let sk = SecretKey::generate();
        let sig = sign(&sk, "a", &1u32);
        verify(&pk_hex(&sk.public()), "a", &1u32, &sig).unwrap();
        assert!(verify(&pk_hex(&sk.public()), "b", &1u32, &sig).is_err());
    }

    #[test]
    fn names_are_checked() {
        assert_eq!(check_name("  PC-Rati ").unwrap(), "PC-Rati");
        assert!(check_name("").is_err());
        assert!(check_name("a\nb").is_err());
        assert!(check_name(&"x".repeat(65)).is_err());
        assert!(check_name(&"ñ".repeat(64)).is_ok());
    }
}
