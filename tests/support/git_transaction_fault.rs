//! Isolated fault fixture: lose the final acknowledgement after Git commits refs.
use std::env;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if !args.iter().any(|arg| arg == "update-ref") {
        let status = Command::new("git").args(args).status().expect("run Git");
        exit(status.code().unwrap_or(2));
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(15));
        exit(86);
    });
    let mut child = Command::new("git")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start transaction");
    let mut input = child.stdin.take().unwrap();
    let writer = std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let line = line.expect("read transaction command");
            writeln!(input, "{line}").expect("forward transaction command");
            input.flush().expect("flush transaction command");
            if line == "commit" {
                // Close the real Git input after commit, including the process
                // behind Git for Windows' launcher, so it exits on EOF.
                break;
            }
        }
    });
    let output = child.stdout.take().unwrap();
    let mut stdout = std::io::stdout().lock();
    for line in BufReader::new(output).lines() {
        let line = line.expect("read transaction acknowledgement");
        if line == "commit: ok" {
            // The refs are committed and locks released before Git acknowledges.
            writer.join().expect("finish transaction command relay");
            child.wait().expect("reap committed fixture child");
            eprintln!("fixture: lost commit acknowledgement");
            exit(23);
        }
        writeln!(stdout, "{line}").expect("forward acknowledgement");
        stdout.flush().expect("flush acknowledgement");
    }
    exit(
        child
            .wait()
            .expect("wait for transaction")
            .code()
            .unwrap_or(2),
    );
}
