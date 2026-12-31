//! Piped subprocess input must be written while both output streams are drained.

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout, Command, Output, Stdio};

/// Public keys, allowed-signers lists and detached signatures only. Never
/// stage a private key, passphrase or commit payload in the temp directory.
pub(crate) struct PublicFile(pub std::path::PathBuf);

impl PublicFile {
    pub(crate) fn create(bytes: &[u8]) -> Result<Self, String> {
        use std::fs::OpenOptions;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::time::{SystemTime, UNIX_EPOCH};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "autopen-{}-{now}-{}.pub",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        if !path.is_absolute() {
            return Err(
                "Select an absolute temporary directory for signature verification.".into(),
            );
        }
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&path)
            .map_err(|error| format!("Could not create a temporary verification file: {error}"))?;
        let guard = Self(path);
        let result = file.write_all(bytes);
        drop(file);
        result.map_err(|error| format!("Could not prepare signature verification: {error}"))?;
        Ok(guard)
    }
}

impl Drop for PublicFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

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

/// Run two independent read-only queries at once. Both finish before this
/// returns, so callers can report their errors in a fixed order.
pub fn both<A: Send, B>(
    first: impl FnOnce() -> A + Send,
    second: impl FnOnce() -> B,
) -> Result<(A, B), String> {
    std::thread::scope(|scope| {
        let first = std::thread::Builder::new()
            .spawn_scoped(scope, first)
            .map_err(|error| format!("could not start a parallel query: {error}"))?;
        let second = second();
        let first = first.join().map_err(|_| "a parallel query panicked")?;
        Ok((first, second))
    })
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

/// Only for noninteractive discovery. A stalled agent must not prevent the
/// user from choosing a different key. Signing and device prompts never use
/// this deadline. Kill and reap only the child we started.
pub(crate) fn probe_output(
    command: &mut Command,
    label: &str,
    seconds: u64,
) -> Result<Output, String> {
    use std::io;
    use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
    use std::time::{Duration, Instant};

    fn collect(
        stream: Option<impl Read + Send + 'static>,
        limit: u64,
    ) -> io::Result<Receiver<io::Result<Vec<u8>>>> {
        let pipe = stream.ok_or_else(|| io::Error::other("missing discovery pipe"))?;
        let (send, receive) = mpsc::sync_channel(1);
        // Separate readers avoid a full stderr pipe blocking stdout. The
        // deadline also covers pipes inherited by another process.
        std::thread::Builder::new().spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe
                .take(limit + 1)
                .read_to_end(&mut bytes)
                .and_then(|length| {
                    if length as u64 > limit {
                        Err(io::Error::other("discovery response is too large"))
                    } else {
                        Ok(bytes)
                    }
                });
            let _ = send.send(result);
        })?;
        Ok(receive)
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{label}: {error}"))?;
    let deadline = Instant::now() + Duration::from_secs(seconds);
    let timed_out = || {
        io::Error::new(
            io::ErrorKind::TimedOut,
            "timed out. Check the agent and refresh local keys.",
        )
    };
    let read = |pipe: Receiver<io::Result<Vec<u8>>>| {
        pipe.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|error| match error {
                RecvTimeoutError::Timeout => timed_out(),
                RecvTimeoutError::Disconnected => io::Error::other("discovery reader stopped"),
            })?
    };
    let result = (|| -> io::Result<Output> {
        let stdout = collect(child.stdout.take(), 8 * 1024 * 1024)?;
        let stderr = collect(child.stderr.take(), 64 * 1024)?;
        let stdout = read(stdout)?;
        let stderr = read(stderr)?;
        // A client may close its output streams before exiting.
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if Instant::now() >= deadline {
                return Err(timed_out());
            }
            std::thread::sleep(Duration::from_millis(2));
        };
        Ok(Output {
            status,
            stdout,
            stderr,
        })
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result.map_err(|error| format!("{label}: {error}"))
}

/// Read at most one bounded page of a potentially very large local Git diff.
/// Drain diagnostics at the same time, including on a truncated result.
pub(crate) fn bounded_output(
    command: &mut Command,
    limit: usize,
    label: &str,
) -> Result<(Vec<u8>, bool), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("{label}: {error}"))?;
    let (Some(stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("{label}: failed to open output pipes"));
    };
    let mut bytes = Vec::new();
    let diagnostics = std::thread::Builder::new()
        .spawn(move || {
            let mut detail = Vec::new();
            let _ = stderr.by_ref().take(8192).read_to_end(&mut detail);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
            detail
        })
        .map_err(|error| {
            let _ = child.kill();
            let _ = child.wait();
            format!("{label}: {error}")
        })?;
    let read = stdout.take(limit as u64 + 1).read_to_end(&mut bytes);
    let truncated = bytes.len() > limit;
    if truncated || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait();
    let detail = diagnostics
        .join()
        .map_err(|_| format!("{label}: could not collect diagnostics"))?;
    read.map_err(|error| format!("{label}: {error}"))?;
    let status = status.map_err(|error| format!("{label}: {error}"))?;
    if !status.success() && !truncated {
        return Err(format!(
            "{label}: {}",
            String::from_utf8_lossy(&detail).trim()
        ));
    }
    bytes.truncate(limit);
    Ok((bytes, truncated))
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
