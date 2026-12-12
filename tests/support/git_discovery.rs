//! Compiled only by the isolated executable-discovery integration test.
use std::env;
use std::process::{Command, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let rejected = env::var_os("AUTOPEN_TEST_REJECT_GIT_ARGUMENT").unwrap();
    if args.iter().any(|arg| arg == &rejected) {
        eprintln!("unused discovery fallback was queried");
        exit(2);
    }
    // exec_path deliberately treats nonzero exit as an absent candidate. Emit
    // invalid machine output instead so querying this unused fallback is visible.
    if args.iter().any(|arg| arg == "--exec-path") {
        use std::io::Write;
        std::io::stdout().write_all(&[0xff, b'\n']).unwrap();
        return;
    }
    let status = Command::new("git").args(args).status().expect("run Git");
    exit(status.code().unwrap_or(2));
}
