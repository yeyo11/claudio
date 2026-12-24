//! The hook as a process sets it off. A hook is the whole process's, so the panic is another run of
//! this test binary's.

use std::process::Command;

const CHILD: &str = "CLAUDIO_MESH_TEST_PANIC";

#[test]
fn a_panic_writes_its_line_to_stderr() {
    if std::env::var_os(CHILD).is_some() {
        claudio_mesh::panic_line::install();
        panic!("the state is gone: {}", 7);
    }
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "a_panic_writes_its_line_to_stderr", "--nocapture"])
        .env(CHILD, "1")
        .output()
        .unwrap();
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    let line = stderr
        .lines()
        .find(|l| l.starts_with("claudio-mesh panic at "))
        .unwrap_or_else(|| panic!("{stderr}"));
    assert!(line.ends_with(": the state is gone: 7"), "{line}");
    // This file is not one of the crate's sources, so its path is not passed on
    assert!(line.starts_with("claudio-mesh panic at <external>:"), "{line}");
}
