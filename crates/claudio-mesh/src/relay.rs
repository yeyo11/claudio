//! The relay that carries the person's devices off the LAN (plan §12 question 6): n0's public
//! relays by default, or a relay of the person's own, reached with an access token.
//!
//! The owner chose a self-hosted `iroh-relay` gated by a shared token. The token comes from a file
//! named by `--relay-token-file`, read once at start: it is never logged, never in an argument or
//! the environment, so no child process sees it, and only a relay of the person's own receives it.

use std::fmt;
use std::io::Read;
use std::path::Path;

use anyhow::{Result, anyhow, bail};
use zeroize::Zeroizing;

use crate::daemon::RelayChoice;
use crate::forward::DEFAULT_RELAY_RATE;

/// The person's own relay, used when a token is configured and no relay is named
pub const OWN_RELAY_URL: &str = "https://relay.josegarrido.dev";
/// Forwarded bodies on a path through a relay of the person's own are paced to this: the relay
/// allows 8 MiB/s per client, and half of it leaves room for the session's frames and the other way
pub const OWN_RELAY_RATE: u64 = 4 << 20;
/// A token longer than this is not one (it travels in an HTTP header)
const MAX_TOKEN: usize = 4096;

/// The relay's access token. Its `Debug` never shows the value, and its memory is wiped on drop.
#[derive(Clone)]
pub struct RelayToken(Zeroizing<String>);

impl fmt::Debug for RelayToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RelayToken(<redacted>)")
    }
}

impl RelayToken {
    /// Reads the token from `path`. An error names the file and what went wrong, never the content.
    pub fn read(path: &Path) -> Result<Self> {
        let shown = path.display();
        let file = match std::fs::File::open(path) {
            Ok(f) => f,
            Err(e) => bail!("--relay-token-file {shown}: cannot open it: {e}"),
        };
        let mut raw = Zeroizing::new(Vec::new());
        if let Err(e) = file.take(MAX_TOKEN as u64 + 1).read_to_end(&mut raw) {
            bail!("--relay-token-file {shown}: cannot read it: {e}");
        }
        let Ok(text) = std::str::from_utf8(&raw) else {
            bail!("--relay-token-file {shown}: the token is not UTF-8 text");
        };
        Self::parse(text).map_err(|e| anyhow!("--relay-token-file {shown}: {e}"))
    }

    /// One word of printable ASCII; surrounding whitespace (a final newline) is dropped
    pub fn parse(text: &str) -> Result<Self> {
        let token = text.trim();
        if token.is_empty() {
            bail!("the token is empty");
        }
        if token.len() > MAX_TOKEN {
            bail!("the token is longer than {MAX_TOKEN} bytes");
        }
        if !token.bytes().all(|b| b.is_ascii_graphic()) {
            bail!("the token must be one word of printable ASCII");
        }
        Ok(RelayToken(Zeroizing::new(token.to_string())))
    }

    /// The value, for the relay map only
    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

/// What the daemon runs with: the relays, the token sent to them, and the pace of forwarded bodies
/// on a relay path
#[derive(Debug)]
pub struct RelaySetup {
    pub relay: RelayChoice,
    pub token: Option<RelayToken>,
    pub forward_rate: u64,
}

/// Settles the relay flags. Without a token nothing changes: n0 by default, at 64 KiB/s. With one,
/// the default relay is the person's own, and the token goes only to relays named for it: never to
/// n0's, and never with relays off. A relay of the person's own (any relay named by URL) carries far
/// more than n0's public ones, so its pace is `OWN_RELAY_RATE` unless `--relay-forward-rate` is given.
pub fn setup(relay: Option<RelayChoice>, token: Option<RelayToken>, rate: Option<u64>) -> Result<RelaySetup> {
    let relay = match (relay, &token) {
        (Some(RelayChoice::N0), Some(_)) => {
            bail!("--relay-token-file is sent only to a relay of the person's own, not with --relay n0")
        }
        (Some(RelayChoice::Off), Some(_)) => bail!("--relay-token-file needs a relay, not --relay off"),
        (Some(r), _) => r,
        (None, Some(_)) => RelayChoice::Custom(vec![OWN_RELAY_URL.to_string()]),
        (None, None) => RelayChoice::N0,
    };
    let own = matches!(relay, RelayChoice::Custom(_));
    let forward_rate = rate.unwrap_or(if own { OWN_RELAY_RATE } else { DEFAULT_RELAY_RATE });
    Ok(RelaySetup { relay, token, forward_rate })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "s3cr3t-relay-token-0123456789";

    fn token() -> RelayToken {
        RelayToken::parse(SECRET).unwrap()
    }

    #[test]
    fn without_a_token_nothing_changes() {
        let s = setup(None, None, None).unwrap();
        assert_eq!(s.relay, RelayChoice::N0);
        assert_eq!(s.forward_rate, DEFAULT_RELAY_RATE);
        assert!(s.token.is_none());
        let off = setup(Some(RelayChoice::Off), None, None).unwrap();
        assert_eq!(off.relay, RelayChoice::Off);
        assert_eq!(off.forward_rate, DEFAULT_RELAY_RATE);
    }

    #[test]
    fn a_token_makes_the_persons_relay_the_default_at_its_own_pace() {
        let s = setup(None, Some(token()), None).unwrap();
        assert_eq!(s.relay, RelayChoice::Custom(vec![OWN_RELAY_URL.to_string()]));
        assert_eq!(s.forward_rate, OWN_RELAY_RATE);
        assert_eq!(s.token.unwrap().expose(), SECRET);
        // A relay named explicitly is kept, and an explicit pace wins
        let url = vec!["https://r.example".to_string()];
        let named = setup(Some(RelayChoice::Custom(url.clone())), Some(token()), Some(1000)).unwrap();
        assert_eq!(named.relay, RelayChoice::Custom(url));
        assert_eq!(named.forward_rate, 1000);
    }

    #[test]
    fn the_token_never_goes_to_n0_or_with_relays_off() {
        for relay in [RelayChoice::N0, RelayChoice::Off] {
            let err = setup(Some(relay), Some(token()), None).unwrap_err().to_string();
            assert!(err.contains("--relay-token-file"), "{err}");
            assert!(!err.contains(SECRET));
        }
    }

    #[test]
    fn the_token_is_never_printed() {
        let t = token();
        assert!(!format!("{t:?}").contains(SECRET));
        let s = setup(None, Some(t), None).unwrap();
        assert!(!format!("{s:?}").contains(SECRET));
        let mut cfg = crate::daemon::Config::new("/nowhere".into());
        cfg.relay = s.relay;
        cfg.relay_token = s.token;
        assert!(!format!("{cfg:?}").contains(SECRET));
    }

    #[test]
    fn the_token_goes_to_the_named_relays() {
        let mut cfg = crate::daemon::Config::new("/nowhere".into());
        let s = setup(None, Some(token()), None).unwrap();
        cfg.relay = s.relay;
        cfg.relay_token = s.token;
        let iroh::RelayMode::Custom(map) = cfg.relay_mode().unwrap() else { panic!("a custom relay map") };
        let url: iroh::RelayUrl = OWN_RELAY_URL.parse().unwrap();
        assert_eq!(map.get(&url).unwrap().auth_token.as_deref(), Some(SECRET));
        // Without a token the map carries none
        cfg.relay_token = None;
        let iroh::RelayMode::Custom(map) = cfg.relay_mode().unwrap() else { panic!("a custom relay map") };
        assert_eq!(map.get(&url).unwrap().auth_token, None);
    }

    #[test]
    fn a_missing_empty_or_malformed_file_is_a_clear_error() {
        let dir = std::env::temp_dir().join(format!("claudio-mesh-relay-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let err = RelayToken::read(&dir.join("missing")).unwrap_err().to_string();
        assert!(err.starts_with("--relay-token-file") && err.contains("cannot open"), "{err}");

        let empty = dir.join("empty");
        std::fs::write(&empty, "\n").unwrap();
        assert!(RelayToken::read(&empty).unwrap_err().to_string().contains("empty"));

        let spaced = dir.join("spaced");
        std::fs::write(&spaced, format!("{SECRET} more\n")).unwrap();
        let err = RelayToken::read(&spaced).unwrap_err().to_string();
        assert!(err.contains("one word") && !err.contains(SECRET), "{err}");

        // A directory opens but cannot be read
        let err = RelayToken::read(&dir).unwrap_err().to_string();
        assert!(err.starts_with("--relay-token-file") && err.contains("cannot read"), "{err}");

        let good = dir.join("good");
        std::fs::write(&good, format!("  {SECRET}\n")).unwrap();
        assert_eq!(RelayToken::read(&good).unwrap().expose(), SECRET);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
