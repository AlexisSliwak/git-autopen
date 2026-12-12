//! Compiled only by the isolated race integration test, never shipped as a binary.
use std::env;
use std::process::{Command, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.iter().any(|arg| arg == "update-ref") {
        let status = Command::new("git")
            .args(["symbolic-ref", "HEAD", "refs/heads/other"])
            .status()
            .expect("switch fixture HEAD immediately before the transaction");
        assert!(status.success());
    }
    let status = Command::new("git").args(args).status().expect("run Git");
    exit(status.code().unwrap_or(2));
}
