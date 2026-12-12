//! Isolated raw writer relay with deterministic response/completion faults.
use std::env;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if !args.iter().any(|arg| arg == "--stdin-paths") {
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
    assert_eq!(env::var("GIT_FLUSH").unwrap(), "1");
    let mut trace = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(env::var_os("AUTOPEN_WRITE_TRACE").unwrap())
        .unwrap();
    writeln!(trace, "writer started").unwrap();
    let mode = env::var("AUTOPEN_WRITE_FAULT").unwrap();
    let mut child = Command::new("git")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    for (index, line) in std::io::stdin().lock().lines().enumerate() {
        writeln!(input, "{}", line.unwrap()).unwrap();
        input.flush().unwrap();
        let mut response = String::new();
        assert_ne!(output.read_line(&mut response).unwrap(), 0);
        if index == 1 && matches!(mode.as_str(), "truncated" | "malformed" | "wrong-width") {
            drop(input);
            assert!(child.wait().unwrap().success());
            match mode.as_str() {
                "truncated" => print!("{}", response.trim_end()),
                "wrong-width" => println!("{}", "a".repeat(64)),
                _ => println!("not-an-object-id"),
            }
            std::io::stdout().flush().unwrap();
            eprintln!("fixture: raw writer response fault");
            exit(23);
        }
        print!("{response}");
        std::io::stdout().flush().unwrap();
    }
    drop(input);
    assert!(child.wait().unwrap().success());
    if mode == "finish-failure" {
        eprintln!("fixture: raw writer failed after last acknowledgement");
        exit(23);
    }
    if mode == "trailing" {
        println!("unexpected extra output");
    }
}
