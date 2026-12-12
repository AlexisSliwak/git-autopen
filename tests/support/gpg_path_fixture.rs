//! Harmless forwarding marker for isolated executable-selection regression tests.
use std::io::Write;
use std::process::{Command, exit};

fn main() {
    if let Some(profile) = std::env::var_os("AUTOPEN_TEST_CONCURRENT_PROFILE") {
        let status = Command::new("git")
            .args(["config", "--local", "autopen.profile"])
            .arg(profile)
            .status().unwrap();
        assert!(status.success());
    }
    let marker = if cfg!(literal) { "literal" } else { "ordinary" };
    writeln!(
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::var_os("AUTOPEN_PATH_TRACE").unwrap())
            .unwrap(),
        "{marker}"
    )
    .unwrap();
    let status = Command::new(std::env::var_os("AUTOPEN_REAL_GPG").unwrap())
        .args(std::env::args_os().skip(1))
        .status()
        .unwrap();
    exit(status.code().unwrap_or(2));
}
