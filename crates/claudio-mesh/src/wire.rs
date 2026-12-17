//! What travels between daemons: length-prefixed postcard frames on QUIC streams.

use anyhow::{Result, bail};
use iroh::endpoint::{RecvStream, SendStream};
use serde::{Deserialize, Serialize};

use crate::devlist::Entry;
use crate::keys::{DeviceCert, hexb};
use crate::state::KnownAddrs;

/// Device to device: admission, the device list, address hints and the heartbeat.
pub const DEVICE_ALPN: &[u8] = b"claudio-mesh/device/1";
/// A new device asks an enrolled device that holds the person key for a certificate.
pub const ENROL_ALPN: &[u8] = b"claudio-mesh/enrol/1";

/// QUIC application close codes.
pub mod close {
    pub const SHUTDOWN: u32 = 0;
    pub const REFUSED: u32 = 1;
    pub const DUPLICATE: u32 = 2;
    pub const HEARTBEAT_LOST: u32 = 3;
    pub const REVOKED: u32 = 4;
    pub const RATE_LIMITED: u32 = 5;
    pub const ENROLLED: u32 = 6;
}

const MAX_FRAME: usize = 4 << 20;

#[derive(Serialize, Deserialize, Debug)]
pub enum Ctl {
    /// The dialler shows its certificate first; the acceptor answers only once it is admitted.
    Hello {
        cert: DeviceCert,
    },
    /// The person's device list, whole on admission and then each new entry.
    Entries {
        entries: Vec<Entry>,
    },
    /// Where the sender is reachable, and where it last reached its other devices.
    Addrs {
        mine: KnownAddrs,
        book: Vec<(Id, KnownAddrs)>,
    },
    Ping {
        n: u64,
    },
    Pong {
        n: u64,
    },
}

/// A device id, hex in memory and 32 raw bytes on the wire.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Id(#[serde(with = "hexb")] pub String);

// One frame per enrolment, read once: boxing it would buy nothing
#[allow(clippy::large_enum_variant)]
#[derive(Serialize, Deserialize, Debug)]
pub enum Enrol {
    Request {
        device_name: String,
    },
    Approved {
        cert: DeviceCert,
        /// The issuer's certificate, so the new device knows whom to dial first
        issuer: DeviceCert,
        entries: Vec<Entry>,
        /// The person key, hex, when the person chose to hand it to the new device
        person_key: Option<String>,
    },
    Denied {
        reason: String,
    },
}

pub async fn write_frame<T: Serialize>(send: &mut SendStream, frame: &T) -> Result<()> {
    let body = postcard::to_allocvec(frame)?;
    if body.len() > MAX_FRAME {
        bail!("frame of {} bytes", body.len());
    }
    let mut buf = Vec::with_capacity(body.len() + 4);
    buf.extend_from_slice(&(body.len() as u32).to_be_bytes());
    buf.extend_from_slice(&body);
    send.write_all(&buf).await?;
    Ok(())
}

pub async fn read_frame<T: for<'de> Deserialize<'de>>(recv: &mut RecvStream) -> Result<T> {
    let mut len = [0u8; 4];
    recv.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    if len > MAX_FRAME {
        bail!("frame of {len} bytes");
    }
    let mut body = vec![0u8; len];
    recv.read_exact(&mut body).await?;
    Ok(postcard::from_bytes(&body)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ping_is_two_bytes_on_the_wire() {
        // variant, varint n: the heartbeat costs almost nothing
        assert_eq!(postcard::to_allocvec(&Ctl::Ping { n: 7 }).unwrap().len(), 2);
        let id = Id("ab".repeat(32));
        let b = postcard::to_allocvec(&id).unwrap();
        assert_eq!(b.len(), 33);
        assert_eq!(postcard::from_bytes::<Id>(&b).unwrap(), id);
    }
}
