//! Piped subprocess input must be written while both output streams are drained.

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout, Command, Output, Stdio};

/// Git and GnuPG run behind a desktop window. Graphical pinentry remains
/// available, but console subprocesses should not open a terminal per commit.
pub fn background_command(program: impl AsRef<OsStr>) -> Command {
    let command = Command::new(program);
    #[cfg(windows)]
    let command = {
        use std::os::windows::process::CommandExt;
        let mut command = command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
        command
    };
    command
}

// Each Git protocol owns its shutdown policy. Keep stdin on the child so callers
// can send EOF independently of draining the buffered response stream.
pub fn start_piped(
    command: &mut Command,
    label: &str,
) -> Result<(Child, BufReader<ChildStdout>), String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start {label}: {error}"))?;
    if let Some(output) = child.stdout.take() {
        return Ok((child, BufReader::new(output)));
    }
    child.stdin.take();
    let _ = child.wait();
    Err(format!("could not open {label} output"))
}

pub fn bounded_line(reader: &mut impl BufRead, limit: u64) -> std::io::Result<Vec<u8>> {
    let mut line = Vec::new();
    reader.take(limit).read_until(b'\n', &mut line)?;
    Ok(line)
}

pub fn check_status(output: &Output, context: impl std::fmt::Display) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    match stderr.trim() {
        "" => Err(context.to_string()),
        detail => Err(format!("{context}: {detail}")),
    }
}

pub fn capture_with_input(
    command: &mut Command,
    input: &[u8],
    label: &str,
) -> Result<Output, String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start {label}: {error}"))?;
    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("could not open {label} standard input"));
    };
    std::thread::scope(|scope| {
        let writer =
            match std::thread::Builder::new().spawn_scoped(scope, move || stdin.write_all(input)) {
                Ok(writer) => writer,
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("could not start {label} input writer: {error}"));
                }
            };
        let output = child
            .wait_with_output()
            .map_err(|error| format!("could not wait for {label}: {error}"));
        let written = writer
            .join()
            .map_err(|_| format!("{label} input writer panicked"))?;
        let output = output?;
        // Early failures commonly close stdin. Preserve their exit status and stderr
        // so the caller can report the actual key/process failure, not just a pipe error.
        if output.status.success() {
            written.map_err(|error| format!("could not send data to {label}: {error}"))?;
        }
        Ok(output)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::time::Duration;

    const FIXTURE: &str = "GIT_AUTOPEN_PIPE_TEST_CHILD";
    const SIZE: usize = 2 * 1024 * 1024;

    fn command(mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", "process::tests::pipe_child", "--nocapture"])
            .env(FIXTURE, mode);
        command
    }

    #[test]
    fn pipe_child() {
        let Ok(mode) = std::env::var(FIXTURE) else {
            return;
        };
        // Bound a regression to a few seconds instead of leaving a wedged test child.
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_secs(5));
            std::process::exit(86);
        });
        if mode == "early-exit" {
            eprintln!("fixture: signing key unavailable");
            std::process::exit(23);
        }
        if mode == "incomplete-success" {
            std::process::exit(0);
        }
        if mode == "empty" {
            let mut input = Vec::new();
            std::io::stdin().read_to_end(&mut input).unwrap();
            assert!(input.is_empty());
            return;
        }
        std::io::stdout().write_all(&vec![b'o'; SIZE]).unwrap();
        std::io::stderr().write_all(&vec![b'e'; SIZE]).unwrap();
        let mut input = Vec::new();
        std::io::stdin().read_to_end(&mut input).unwrap();
        assert_eq!(input, vec![b'i'; SIZE]);
    }

    #[test]
    fn drains_both_streams_while_sending_large_input() {
        let output =
            capture_with_input(&mut command("duplex"), &vec![b'i'; SIZE], "fixture").unwrap();
        assert!(
            output.status.success(),
            "child exited with {}",
            output.status
        );
        assert!(output.stdout.len() >= SIZE);
        assert_eq!(output.stderr, vec![b'e'; SIZE]);
    }

    #[test]
    fn preserves_failure_diagnostics_when_child_closes_input_early() {
        let output =
            capture_with_input(&mut command("early-exit"), &vec![b'i'; SIZE], "fixture").unwrap();
        assert_eq!(output.status.code(), Some(23));
        assert!(String::from_utf8_lossy(&output.stderr).contains("signing key unavailable"));
    }

    #[test]
    fn empty_input_closes_stdin_and_incomplete_success_is_rejected() {
        assert!(
            capture_with_input(&mut command("empty"), &[], "fixture")
                .unwrap()
                .status
                .success()
        );
        assert!(
            capture_with_input(
                &mut command("incomplete-success"),
                &vec![b'i'; SIZE],
                "fixture"
            )
            .is_err()
        );
    }
}
