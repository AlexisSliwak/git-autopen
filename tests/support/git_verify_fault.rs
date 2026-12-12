//! Isolated fixture: corrupt a later record after real Git verifies both commits.
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::process::{Command, Stdio, exit};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if !args.iter().any(|arg| arg == "--format=%H%x00%G?%x00%GP") {
        let status = Command::new("git").args(args).status().expect("run Git");
        exit(status.code().unwrap_or(2));
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(15));
        exit(86);
    });
    let mut input = Vec::new();
    std::io::stdin().read_to_end(&mut input).unwrap();
    let mut child = Command::new("git")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start real signature verification");
    child.stdin.take().unwrap().write_all(&input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    let mut records: Vec<_> = text.lines().map(str::to_owned).collect();
    let mode = env::var("AUTOPEN_TEST_VERIFY_FAULT").unwrap();
    if mode == "parallel-malformed" {
        assert!(records.len() >= 2, "fault requires a later record");
    } else {
        assert_eq!(records.len(), 2, "fault requires a real two-record batch");
    }
    let fingerprint = env::var("AUTOPEN_TEST_FINGERPRINT").unwrap();
    for record in &records {
        let fields: Vec<_> = record.split('\0').collect();
        assert_eq!(fields.len(), 3);
        assert!(matches!(fields[1], "G" | "U"));
        assert_eq!(fields[2], fingerprint);
    }
    let evidence = env::var_os("AUTOPEN_TEST_VERIFIED_RECORDS").unwrap();
    let mut inject_parallel_failure = false;
    if mode == "parallel-malformed" {
        let directory = std::path::PathBuf::from(evidence);
        let first_oid = records[0].split('\0').next().unwrap();
        fs::write(directory.join(format!("{first_oid}.txt")), &text).unwrap();
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(directory.join("failure-claimed"))
        {
            Ok(_) => inject_parallel_failure = true,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => panic!("could not claim fault: {error}"),
        }
    } else {
        fs::write(evidence, &text).unwrap();
    }
    let second_oid = records[1].split('\0').next().unwrap().to_owned();
    match mode.as_str() {
        "missing" => {
            records.pop();
        }
        "reordered" => records.swap(0, 1),
        "malformed" => records[1] = format!("{second_oid}\0Q\0{fingerprint}"),
        "bad-status" => records[1] = format!("{second_oid}\0B\0{fingerprint}"),
        "wrong-fingerprint" => records[1] = format!("{second_oid}\0G\0{}", "0".repeat(40)),
        "parallel-malformed" if inject_parallel_failure => {
            records[1] = format!("{second_oid}\0Q\0{fingerprint}");
        }
        "parallel-malformed" => {}
        mode => panic!("unknown verification fault {mode}"),
    }
    let mut stdout = std::io::stdout().lock();
    for record in records {
        writeln!(stdout, "{record}").unwrap();
    }
}
