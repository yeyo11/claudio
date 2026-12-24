//! The one line a panic writes to stderr, which the supervisor in Claudio's core reads and reports
//! (`packages/core/src/mesh/supervisor.ts`). The daemon sends nothing itself: it is built
//! `panic = "abort"` and size-optimised, and an SDK would bring a second HTTP stack and a second way
//! out of the machine (docs/plans/telemetry.md).

use std::io::Write;

/// Longer than any message of ours; bounds what an error's text can put on one line
const MAX_MESSAGE: usize = 300;

/// Replaces the default hook, whose report holds the source file's full path: a dependency's is
/// under the home of whoever built the binary.
pub fn install() {
    std::panic::set_hook(Box::new(|info| {
        let payload = info.payload();
        let message = payload
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
            .unwrap_or("a panic with no message");
        let (file, line) = info.location().map_or(("", 0), |l| (l.file(), l.line()));
        // Not `eprintln!`, which panics on a closed stderr
        let _ = writeln!(std::io::stderr(), "{}", report(file, line, message));
    }));
}

/// `claudio-mesh panic at <file>:<line>: <message>`, on one line
fn report(file: &str, line: u32, message: &str) -> String {
    let message: String =
        message.chars().take(MAX_MESSAGE).map(|c| if c.is_control() { ' ' } else { c }).collect();
    format!("claudio-mesh panic at {}:{line}: {message}", crate_path(file))
}

/// The file as `<crate>/<path>`: nothing before the crate, which names the machine that built it
fn crate_path(file: &str) -> String {
    let under = |mark: &str| file.split_once(mark).map(|(_, rest)| rest);
    // A dependency: `…/registry/src/<index>/<crate>-<version>/src/…`
    let known = under("/registry/src/")
        .and_then(|rest| rest.split_once('/'))
        .map(|(_, rest)| rest.to_owned())
        // The standard library: `/rustc/<hash>/library/<crate>/src/…`
        .or_else(|| file.starts_with("/rustc/").then(|| under("/library/")).flatten().map(str::to_owned))
        // Our own, which cargo names relative to the crate or to the repository
        .or_else(|| {
            let own = file.strip_prefix("crates/claudio-mesh/").unwrap_or(file);
            own.starts_with("src/").then(|| format!("claudio-mesh/{own}"))
        });
    match known {
        Some(path) if !path.contains(char::is_whitespace) => path,
        _ => "<external>".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_named_from_its_crate_and_never_from_the_machine() {
        let cases = [
            ("src/daemon.rs", "claudio-mesh/src/daemon.rs"),
            ("crates/claudio-mesh/src/project/git.rs", "claudio-mesh/src/project/git.rs"),
            (
                "/home/zoraida/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/iroh-1.7.0/src/endpoint.rs",
                "iroh-1.7.0/src/endpoint.rs",
            ),
            ("/rustc/0123abc/library/core/src/option.rs", "core/src/option.rs"),
            ("/home/zoraida/.cargo/git/checkouts/quillberg-1f/ab12/src/lib.rs", "<external>"),
            ("/home/zoraida/quillberg/library/x.rs", "<external>"),
        ];
        for (file, expected) in cases {
            assert_eq!(crate_path(file), expected, "{file}");
        }
    }

    #[test]
    fn the_report_is_one_line_of_bounded_length() {
        let line = report("src/daemon.rs", 7, &format!("first\nsecond\r\n{}", "é".repeat(1000)));
        assert!(
            line.starts_with("claudio-mesh panic at claudio-mesh/src/daemon.rs:7: first second  é"),
            "{line}"
        );
        assert!(!line.contains(['\n', '\r']));
        assert!(line.chars().count() < MAX_MESSAGE + 100);
    }
}
