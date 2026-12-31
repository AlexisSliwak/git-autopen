//! Isolated fixture: real GnuPG signs, but one chosen signature covers other bytes.
use std::io::{Read, Write};
use std::process::{Command, Stdio, exit};

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let mut gpg = Command::new(std::env::var_os("AUTOPEN_REAL_GPG").unwrap());
    gpg.args(&args);
    let log = std::env::var_os("AUTOPEN_TAMPER_LOG");
    let (true, Some(log)) = (args.iter().any(|arg| arg == "--detach-sign"), log) else {
        exit(gpg.status().unwrap().code().unwrap_or(2));
    };
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)
        .unwrap();
    writeln!(file, "signed").unwrap();
    let count = std::fs::read_to_string(log).unwrap().lines().count();
    let mut payload = Vec::new();
    std::io::stdin().read_to_end(&mut payload).unwrap();
    if count.to_string() == std::env::var("AUTOPEN_TAMPER_AT").unwrap() {
        payload.push(b'!');
    }
    let mut child = gpg.stdin(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(&payload).unwrap();
    exit(child.wait().unwrap().code().unwrap_or(2));
}
