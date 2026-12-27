//! What travels between daemons: length-prefixed postcard frames on QUIC streams.

use anyhow::{Result, bail};
use iroh::endpoint::SendStream;
use serde::{Deserialize, Deserializer, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::capacity::Capacity;
use crate::devlist::Entry;
use crate::forward::ApiRange;
use crate::keys::{DeviceCert, hexb};
use crate::mine;
use crate::profile::{InitialSwitches, Op};
use crate::state::KnownAddrs;

/// Device to device: admission, the device list, address hints, the heartbeat and the profile.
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
    /// The peer does not read what it is sent: its queue is full
    pub const OVERLOADED: u32 = 7;
}

/// A device list of 4,096 entries fits; only an admitted peer may send this much.
pub const MAX_FRAME: usize = 4 << 20;
/// What a peer that is not admitted yet may send: a hello (one certificate) or an enrolment request
/// (one name). Its 4-byte length must not make us set aside megabytes before it has proved anything.
pub const MAX_UNADMITTED_FRAME: usize = 4 << 10;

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
    /// The profile ops held, per author: the highest seq and a hash of the set. Sent at the start of
    /// every session; the peer answers with the ops of every author the two disagree on.
    ProfileSummary {
        authors: Vec<(Id, u64, Id)>,
        /// Whether the sender holds the profile key; a peer that does hands it over
        has_key: bool,
    },
    /// Profile ops: a catch-up, a new write, or ops forwarded from another device.
    ProfileOps {
        ops: Vec<Op>,
    },
    /// The person's profile key, for a device enrolled without the person key.
    ProfileKey {
        key: Id,
    },
    /// What the sender's core reported: the API range it answers forwarded requests with (none
    /// while it does not serve them) and its capacity. Sent at the start of a session and with the
    /// heartbeat after each change; only the person's own devices receive it.
    Status {
        api: Option<ApiRange>,
        capacity: Option<Capacity>,
        /// What kind of machine the sender is, as its core detected it. Added after the first
        /// release: a daemon of before reads the frame without it (postcard ignores what follows a
        /// value), and a frame of before reads here as `None` ([`trailing`]).
        #[serde(default, deserialize_with = "trailing")]
        kind: Option<DeviceKind>,
        /// The version of the "My devices" space's frames the sender speaks ([`mine::MINE_VERSION`]),
        /// none for a daemon that has no space. The four `Mine*` frames go only to a peer that
        /// announced it: a daemon of before ends the session on a variant it cannot decode. Read
        /// as [`trailing`], after `kind`.
        #[serde(default, deserialize_with = "trailing")]
        mine: Option<u8>,
    },
    /// The space held, per scope and author: `(device, floor, head, head hash)`. Sent once the peer
    /// announced the space, at most [`mine::SUMMARY_SCOPES`] scopes a frame, the last one marked
    /// `last` (a single empty one when nothing is held); the peer asks for what lies above its own
    /// head with [`Ctl::MineWant`], and for the op at a head whose hash differs from its own.
    MineSummary {
        scopes: Vec<ScopeSummary>,
        last: bool,
    },
    /// One author's ops in one scope above `after`, asked for a page at a time.
    MineWant {
        scope: Id,
        device: Id,
        after: u64,
    },
    /// One author's ops in one scope, in seq order: the answer to a [`Ctl::MineWant`] (`more` says
    /// whether another page follows), or a new op or a relay (`more` is none).
    MineOps {
        scope: Id,
        device: Id,
        ops: Vec<mine::Op>,
        more: Option<bool>,
    },
    /// An ephemeral message of the core's for one scope (presence, topic claims), never logged and
    /// never relayed; its sender is the session's device.
    MineSignal {
        scope: Id,
        payload: String,
    },
}

/// One scope of a [`Ctl::MineSummary`]: its id and, per author, `(device, floor, head, head hash)`.
pub type ScopeSummary = (Id, Vec<(Id, u64, u64, Id)>);

/// What kind of machine a device is: what its mark draws on the person's other devices. Its core
/// detects it (`CLAUDIO_DEVICE_KIND`, the headless profile, a battery, the desktop app) and says it
/// with `presence.setKind`; the daemon sends it with its status.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Desktop,
    Laptop,
    Server,
}

/// A field appended to the end of a frame after a release. postcard is not self-describing, so a
/// frame of an older daemon simply ends before the field: reading it fails at the end of the input,
/// and that reads as `None`. So does a value this build does not know (a kind added later), rather
/// than refusing the whole frame and with it the session. Only for the last field of a frame.
pub fn trailing<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Ok(Option::<T>::deserialize(d).unwrap_or(None))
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
        /// What the new device takes from the profile, as the person chose on the approving device
        /// (its initial switches). Last, and read as [`trailing`]: a new device of before ignores
        /// it, and an approval of before reads as `None` (the defaults).
        #[serde(default, deserialize_with = "trailing")]
        takes: Option<InitialSwitches>,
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

/// A frame of at most [`MAX_FRAME`] bytes, from an admitted peer.
pub async fn read_frame<T: for<'de> Deserialize<'de>, R: AsyncRead + Unpin>(recv: &mut R) -> Result<T> {
    read_frame_max(recv, MAX_FRAME).await
}

/// A frame of at most `max` bytes. The buffer grows with the bytes that arrive, never from the
/// announced length alone, so a length with no body behind it costs nothing.
pub async fn read_frame_max<T: for<'de> Deserialize<'de>, R: AsyncRead + Unpin>(
    recv: &mut R,
    max: usize,
) -> Result<T> {
    let mut len = [0u8; 4];
    recv.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    if len > max {
        bail!("frame of {len} bytes, at most {max} here");
    }
    let mut body = Vec::new();
    (&mut *recv).take(len as u64).read_to_end(&mut body).await?;
    if body.len() < len {
        bail!("the stream ended inside a frame");
    }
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

    /// The frames as the first release wrote them, before the fields read as [`trailing`]
    #[derive(Serialize, Deserialize, Debug)]
    enum OldCtl {
        Hello { cert: DeviceCert },
        Entries { entries: Vec<Entry> },
        Addrs { mine: KnownAddrs, book: Vec<(Id, KnownAddrs)> },
        Ping { n: u64 },
        Pong { n: u64 },
        ProfileSummary { authors: Vec<(Id, u64, Id)>, has_key: bool },
        ProfileOps { ops: Vec<Op> },
        ProfileKey { key: Id },
        Status { api: Option<ApiRange>, capacity: Option<Capacity> },
    }

    #[allow(clippy::large_enum_variant)]
    #[derive(Serialize, Deserialize, Debug)]
    enum OldEnrol {
        Request { device_name: String },
        Approved { cert: DeviceCert, issuer: DeviceCert, entries: Vec<Entry>, person_key: Option<String> },
        Denied { reason: String },
    }

    #[test]
    fn a_status_carries_the_kind_and_old_and_new_daemons_read_each_others() {
        let api = Some(ApiRange { current: 3, min: 2 });
        let new = postcard::to_allocvec(&Ctl::Status {
            api,
            capacity: None,
            kind: Some(DeviceKind::Laptop),
            mine: None,
        })
        .unwrap();
        match postcard::from_bytes::<Ctl>(&new).unwrap() {
            Ctl::Status { kind, api: a, .. } => assert_eq!((kind, a), (Some(DeviceKind::Laptop), api)),
            f => panic!("{f:?}"),
        }
        // A daemon of before reads the new frame and leaves the kind
        match postcard::from_bytes::<OldCtl>(&new).unwrap() {
            OldCtl::Status { api: a, capacity } => assert_eq!((a, capacity), (api, None)),
            f => panic!("{f:?}"),
        }
        // A frame of before reads here without a kind, and does not close the session
        let old = postcard::to_allocvec(&OldCtl::Status { api, capacity: None }).unwrap();
        match postcard::from_bytes::<Ctl>(&old).unwrap() {
            Ctl::Status { kind, api: a, .. } => assert_eq!((kind, a), (None, api)),
            f => panic!("{f:?}"),
        }
        // A kind added after this build reads as unknown, not as a broken frame
        let mut later = old.clone();
        later.extend_from_slice(&[1, 9]);
        assert!(matches!(postcard::from_bytes::<Ctl>(&later).unwrap(), Ctl::Status { kind: None, .. }));
        assert_eq!(serde_json::to_value(DeviceKind::Server).unwrap(), serde_json::json!("server"));
    }

    /// The frames as the release before the space wrote them: `Status` with its kind
    #[derive(Serialize, Deserialize, Debug)]
    enum KindCtl {
        Hello {
            cert: DeviceCert,
        },
        Entries {
            entries: Vec<Entry>,
        },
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
        ProfileSummary {
            authors: Vec<(Id, u64, Id)>,
            has_key: bool,
        },
        ProfileOps {
            ops: Vec<Op>,
        },
        ProfileKey {
            key: Id,
        },
        Status {
            api: Option<ApiRange>,
            capacity: Option<Capacity>,
            #[serde(default, deserialize_with = "trailing")]
            kind: Option<DeviceKind>,
        },
    }

    #[test]
    fn a_status_announces_the_space_and_is_read_both_ways() {
        let api = Some(ApiRange { current: 3, min: 2 });
        for kind in [None, Some(DeviceKind::Server)] {
            let new = postcard::to_allocvec(&Ctl::Status {
                api,
                capacity: None,
                kind,
                mine: Some(mine::MINE_VERSION),
            })
            .unwrap();
            match postcard::from_bytes::<Ctl>(&new).unwrap() {
                Ctl::Status { kind: k, mine: m, .. } => assert_eq!((k, m), (kind, Some(mine::MINE_VERSION))),
                f => panic!("{f:?}"),
            }
            // A daemon of before the space reads the new frame, kind and all, and leaves the rest
            match postcard::from_bytes::<KindCtl>(&new).unwrap() {
                KindCtl::Status { kind: k, api: a, .. } => assert_eq!((k, a), (kind, api)),
                f => panic!("{f:?}"),
            }
            // A frame of before the space reads here as a peer without it
            let old = postcard::to_allocvec(&KindCtl::Status { api, capacity: None, kind }).unwrap();
            match postcard::from_bytes::<Ctl>(&old).unwrap() {
                Ctl::Status { kind: k, mine: m, .. } => assert_eq!((k, m), (kind, None)),
                f => panic!("{f:?}"),
            }
        }
        // And one of before the kind, too
        let oldest = postcard::to_allocvec(&OldCtl::Status { api, capacity: None }).unwrap();
        assert!(matches!(
            postcard::from_bytes::<Ctl>(&oldest).unwrap(),
            Ctl::Status { kind: None, mine: None, .. }
        ));
        // The new frames keep the old ones' numbers: a frame of before reads the same
        let ping = postcard::to_allocvec(&KindCtl::Ping { n: 3 }).unwrap();
        assert!(matches!(postcard::from_bytes::<Ctl>(&ping).unwrap(), Ctl::Ping { n: 3 }));
        let want = Ctl::MineWant { scope: Id("ab".repeat(32)), device: Id("cd".repeat(32)), after: 7 };
        let b = postcard::to_allocvec(&want).unwrap();
        assert!(matches!(postcard::from_bytes::<Ctl>(&b).unwrap(), Ctl::MineWant { after: 7, .. }));
        // A daemon of before cannot read it: why it goes only to a peer that announced the space
        assert!(postcard::from_bytes::<KindCtl>(&b).is_err());
    }

    #[test]
    fn an_approval_carries_what_the_new_device_takes_and_stays_readable_both_ways() {
        let person = iroh::SecretKey::generate();
        let cert = DeviceCert::issue(&person, &iroh::SecretKey::generate().public(), "new");
        let issuer = DeviceCert::issue(&person, &iroh::SecretKey::generate().public(), "old");
        let takes = InitialSwitches {
            plugins: false,
            mcp_servers: true,
            user_files: true,
            settings: false,
            claudio_settings: true,
        };
        let new = postcard::to_allocvec(&Enrol::Approved {
            cert: cert.clone(),
            issuer: issuer.clone(),
            entries: vec![],
            person_key: None,
            takes: Some(takes.clone()),
        })
        .unwrap();
        assert!(
            matches!(postcard::from_bytes::<Enrol>(&new).unwrap(), Enrol::Approved { takes: Some(t), .. } if t == takes)
        );
        assert!(matches!(postcard::from_bytes::<OldEnrol>(&new).unwrap(), OldEnrol::Approved { .. }));
        let old =
            postcard::to_allocvec(&OldEnrol::Approved { cert, issuer, entries: vec![], person_key: None })
                .unwrap();
        assert!(matches!(postcard::from_bytes::<Enrol>(&old).unwrap(), Enrol::Approved { takes: None, .. }));
    }

    #[tokio::test]
    async fn a_length_over_the_cap_is_refused_before_any_body_and_a_short_body_fails() {
        use tokio::io::AsyncWriteExt;
        let (mut tx, mut rx) = tokio::io::duplex(64);
        // 4 MiB announced on a stream that may carry 4 KiB: refused at once, with no body sent
        tx.write_all(&(MAX_FRAME as u32).to_be_bytes()).await.unwrap();
        let e = read_frame_max::<Ctl, _>(&mut rx, MAX_UNADMITTED_FRAME).await.unwrap_err();
        assert!(e.to_string().contains("at most 4096"), "{e}");

        let (mut tx, mut rx) = tokio::io::duplex(64);
        tx.write_all(&1000u32.to_be_bytes()).await.unwrap();
        tx.write_all(&[1, 2, 3]).await.unwrap();
        drop(tx);
        let e = read_frame_max::<Ctl, _>(&mut rx, MAX_UNADMITTED_FRAME).await.unwrap_err();
        assert!(e.to_string().contains("ended inside"), "{e}");

        let (mut tx, mut rx) = tokio::io::duplex(64);
        let body = postcard::to_allocvec(&Ctl::Pong { n: 9 }).unwrap();
        tx.write_all(&(body.len() as u32).to_be_bytes()).await.unwrap();
        tx.write_all(&body).await.unwrap();
        assert!(matches!(read_frame_max::<Ctl, _>(&mut rx, 16).await.unwrap(), Ctl::Pong { n: 9 }));
    }
}
