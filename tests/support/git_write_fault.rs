//! Exercise Git maintenance and acknowledgement failures during a real rewrite.
use std::env;
use std::io::{self, Write};
use std::process::{Command, Stdio, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let mode = env::var("AUTOPEN_WRITE_FAULT").unwrap();
    let repack = || {
        assert!(
            Command::new("git")
                .args(["repack", "-adq"])
                .status()
                .unwrap()
                .success()
        );
    };
    if mode == "repack" && args.iter().any(|arg| arg == "update-ref") {
        // The guard must outlive both index-pack and signature verification.
        repack();
    }
    if !args
        .windows(2)
        .any(|pair| pair[0] == "index-pack" && pair[1] == "--stdin")
    {
        exit(
            Command::new("git")
                .args(args)
                .status()
                .unwrap()
                .code()
                .unwrap_or(2),
        );
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(15));
        exit(86);
    });
    let mut trace = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(env::var_os("AUTOPEN_WRITE_TRACE").unwrap())
        .unwrap();
    writeln!(trace, "writer started").unwrap();
    if mode == "early-error" {
        eprintln!("fixture: pack rejected before reading stdin");
        io::stderr().write_all(&vec![b'e'; 1024 * 1024]).unwrap();
        exit(23);
    }
    if mode == "oversized" {
        io::stdout().write_all(&vec![b'x'; 1024 * 1024]).unwrap();
    }
    let output = Command::new("git")
        .args(args)
        .stdin(Stdio::inherit())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let line = String::from_utf8(output.stdout).unwrap();
    let id = line
        .strip_prefix("keep\t")
        .unwrap()
        .strip_suffix('\n')
        .unwrap();
    match mode.as_str() {
        "repack" => {
            repack();
            print!("{line}");
        }
        "truncated" => print!("{}", line.trim_end()),
        "malformed" => println!("keep\t{}", "z".repeat(id.len())),
        "wrong-width" => println!("keep\t{}", "a".repeat(104 - id.len())),
        "wrong-checksum" => println!("keep\t{}", "0".repeat(id.len())),
        "trailing" => println!("{line}unexpected extra output"),
        "finish-failure" | "oversized" | "valid" => print!("{line}"),
        _ => panic!("unexpected fault mode"),
    }
    io::stdout().flush().unwrap();
    if mode == "finish-failure" {
        eprintln!("fixture: failed after pack acknowledgement");
        exit(23);
    }
}
