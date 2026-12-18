//! Sealing what a device writes to git refs (plan §7.4, §12 question 2): `age` with X25519
//! recipients, one for each device of every current member.
//!
//! A device's X25519 key is its Ed25519 device key in Montgomery form, as libsodium's
//! `crypto_sign_ed25519_pk_to_curve25519` and age's `ssh-ed25519` recipients do it: the recipient
//! follows from the device id alone, so a writer seals to a device it has only seen named in a
//! certificate or an invite, and no key is distributed or stored. Reusing one key pair for
//! Ed25519 signatures and X25519 is analysed in "On using the same key pair for Ed25519 and an
//! X25519 based KEM" (eprint 2021/509), which `ed25519-dalek`'s `to_scalar_bytes` cites.
//!
//! `age` 0.13 marks X25519 deprecated in favour of its post-quantum recipient. X25519 is the
//! owner's choice (plan §12, question 2: what SOPS reads, about 200 B per member per batch against
//! 1.3 KiB), with a dated review once SOPS reads the post-quantum type; hence the `allow` below.
#![allow(deprecated)]

use std::io::{Read, Write};
use std::str::FromStr;

use anyhow::{Result, anyhow, bail};
use iroh::{PublicKey, SecretKey};
use zeroize::Zeroizing;

/// The largest plaintext opened: a batch of a device's whole log stays far below it
pub const MAX_PLAIN: u64 = 256 << 20;

/// The X25519 recipient of a device. Refused for a weak (small-order) key, which would make every
/// seal to the set fail.
pub fn recipient(device: &PublicKey) -> Result<age::x25519::Recipient> {
    let vk = device.as_verifying_key();
    if vk.is_weak() {
        bail!("a device key of small order");
    }
    let mont = vk.to_montgomery().to_bytes();
    let hrp = bech32::Hrp::parse("age").map_err(|e| anyhow!("{e}"))?;
    let text = bech32::encode_lower::<bech32::Bech32>(hrp, &mont).map_err(|e| anyhow!("{e}"))?;
    age::x25519::Recipient::from_str(&text).map_err(|e| anyhow!("{e}"))
}

/// The X25519 identity of this device, from its device key.
pub fn identity(device: &SecretKey) -> Result<age::x25519::Identity> {
    let scalar = Zeroizing::new(device.as_signing_key().to_scalar_bytes());
    let hrp = bech32::Hrp::parse("AGE-SECRET-KEY-").map_err(|e| anyhow!("{e}"))?;
    let text = Zeroizing::new(
        bech32::encode_upper::<bech32::Bech32>(hrp, scalar.as_slice()).map_err(|e| anyhow!("{e}"))?,
    );
    age::x25519::Identity::from_str(&text).map_err(|e| anyhow!("{e}"))
}

/// `plain` sealed to every recipient.
pub fn seal(recipients: &[age::x25519::Recipient], plain: &[u8]) -> Result<Vec<u8>> {
    if recipients.is_empty() {
        bail!("no recipient to seal to");
    }
    let enc = age::Encryptor::with_recipients(recipients.iter().map(|r| r as &dyn age::Recipient))?;
    let mut out = Vec::with_capacity(plain.len() + 256 + 200 * recipients.len());
    let mut w = enc.wrap_output(&mut out)?;
    w.write_all(plain)?;
    w.finish()?;
    Ok(out)
}

/// What a sealed file holds, when this identity is one of its recipients; `None` when it is not.
pub fn open(identity: &age::x25519::Identity, sealed: &[u8]) -> Result<Option<Vec<u8>>> {
    let dec = age::Decryptor::new(sealed)?;
    match dec.decrypt(std::iter::once(identity as &dyn age::Identity)) {
        Ok(r) => {
            let mut out = Vec::new();
            r.take(MAX_PLAIN + 1).read_to_end(&mut out)?;
            if out.len() as u64 > MAX_PLAIN {
                bail!("a sealed file of over {MAX_PLAIN} bytes");
            }
            Ok(Some(out))
        }
        Err(age::DecryptError::NoMatchingKeys) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_opens_what_is_sealed_to_its_id_and_no_other_does() {
        let a = SecretKey::generate();
        let b = SecretKey::generate();
        let c = SecretKey::generate();
        // The identity derived from the secret key matches the recipient derived from the id
        assert_eq!(identity(&a).unwrap().to_public(), recipient(&a.public()).unwrap());
        let sealed =
            seal(&[recipient(&a.public()).unwrap(), recipient(&b.public()).unwrap()], b"hello").unwrap();
        assert_eq!(open(&identity(&a).unwrap(), &sealed).unwrap().as_deref(), Some(&b"hello"[..]));
        assert_eq!(open(&identity(&b).unwrap(), &sealed).unwrap().as_deref(), Some(&b"hello"[..]));
        assert_eq!(open(&identity(&c).unwrap(), &sealed).unwrap(), None);
        // A few hundred bytes on top of the payload: about 100 per recipient, plus the stanza of
        // random length age adds to some files (grease)
        for _ in 0..20 {
            let n =
                seal(&[recipient(&a.public()).unwrap(), recipient(&b.public()).unwrap()], b"hello").unwrap();
            assert!(n.len() < 1024, "{}", n.len());
        }
        // Nothing of the plaintext in clear, and a broken file is an error, not "not mine"
        assert!(!sealed.windows(5).any(|w| w == b"hello"));
        let mut bad = sealed.clone();
        let n = bad.len();
        bad[n - 3] ^= 1;
        assert!(open(&identity(&a).unwrap(), &bad).is_err());
        assert!(seal(&[], b"x").is_err());
    }
}
