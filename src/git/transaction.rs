//! Prepare through HEAD so Git locks both HEAD and its branch before we recheck it.
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdout};

use super::Git;
use crate::process::{both, bounded_line, start_piped};

// Replies are short ASCII acknowledgements, not arbitrary process output.
const MAX_RESPONSE_BYTES: u64 = 128;

struct Transaction {
    child: Child,
    output: BufReader<ChildStdout>,
    commit_requested: bool,
}

impl Transaction {
    fn exchange(&mut self, command: &str, expected: &str) -> Result<(), String> {
        self.child
            .stdin
            .as_mut()
            .ok_or("transaction input is closed")?
            .write_all(command.as_bytes())
            .map_err(|error| format!("could not send ref transaction: {error}"))?;
        read_response(&mut self.output, expected)
    }
}

fn read_response(reader: &mut impl BufRead, expected: &str) -> Result<(), String> {
    let mut response = bounded_line(reader, MAX_RESPONSE_BYTES)
        .map_err(|error| format!("could not read ref transaction: {error}"))?;
    if response.last() != Some(&b'\n') {
        return Err(if response.len() as u64 == MAX_RESPONSE_BYTES {
            "Git returned an overlong ref transaction response".to_owned()
        } else {
            "Git returned an unterminated ref transaction response".to_owned()
        });
    }
    response.pop();
    if response.last() == Some(&b'\r') {
        response.pop();
    }
    let response = String::from_utf8(response)
        .map_err(|_| "Git returned a non-UTF-8 ref transaction response".to_owned())?;
    if response != expected {
        return Err(format!(
            "expected Git transaction response {expected:?}, received {response:?}"
        ));
    }
    Ok(())
}

impl Drop for Transaction {
    fn drop(&mut self) {
        if !self.commit_requested {
            if let Some(input) = &mut self.child.stdin {
                let _ = input.write_all(b"abort\n");
            }
        }
        self.child.stdin.take();
        // Before commit, explicitly abort. After a commit attempt, EOF lets Git
        // finish that request (or abort an incomplete one); never imply rollback
        // after losing its acknowledgement. Drain before waiting so Git can
        // release locks, including on Windows where killing bypasses cleanup.
        let _ = std::io::copy(&mut self.output, &mut std::io::sink());
        let _ = self.child.wait();
    }
}

pub(super) fn update(
    git: &Git,
    branch: &str,
    old_tip: &str,
    new_tip: &str,
    backup: &str,
    receipt: Option<&Path>,
    source_backup: Option<&str>,
) -> Result<(), String> {
    let (child, output) = start_piped(
        git.command().args([
            "update-ref",
            "-m",
            "git-autopen: rewrite reviewed history",
            "--stdin",
        ]),
        "ref transaction",
    )?;
    let mut transaction = Transaction {
        child,
        output,
        commit_requested: false,
    };
    transaction.exchange("start\n", "start: ok")?;
    // A reversal locks the original backup at the reviewed target, together
    // with HEAD and the fresh backup. The original backup is never consumed.
    let verify = source_backup
        .map(|name| format!("verify {name} {new_tip}\n"))
        .unwrap_or_default();
    transaction.exchange(
        &format!("{verify}create {backup} {old_tip}\nupdate HEAD {new_tip} {old_tip}\nprepare\n"),
        "prepare: ok",
    )?;
    // The prepared HEAD update holds the symbolic ref and referent locks until
    // commit/abort. A checkout cannot slip between this check and publication.
    let (actual_branch, repository) = both(
        || git.capture_text(&["symbolic-ref", "--quiet", "HEAD"]),
        || git.check_repository(),
    )?;
    let actual_branch = actual_branch?;
    if actual_branch != branch {
        return Err(format!(
            "HEAD changed during the rewrite (expected {branch}, found {actual_branch})"
        ));
    }
    repository?;
    // Persist exactly what to inspect if either process stops after commit.
    // An unresolved attempt must never be overwritten by a later one. The
    // desktop removes the record only after receiving a complete result.
    if let Some(path) = receipt {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut record = options.open(path).map_err(|error| {
            format!("Could not create the recovery record. Check Backups before retrying. {error}")
        })?;
        write!(record, "{branch}\0{old_tip}\0{new_tip}\0{backup}\0")
            .and_then(|()| record.sync_all())
            .map_err(|error| {
                format!("Could not save the recovery record. Stopped before publication. {error}")
            })?;
    }
    // Even a failed write can have sent part or all of the request. Beyond this
    // point, an I/O/protocol error cannot establish that refs remained unchanged.
    transaction.commit_requested = true;
    transaction
        .exchange("commit\n", "commit: ok")
        .map_err(|error| {
            format!(
                "commit outcome could not be confirmed; refs may already have changed; \
             inspect both refs before retrying (if committed, {branch} is at {new_tip} \
             and backup {backup} is at {old_tip}): {error}"
            )
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn transaction_responses_require_complete_exact_acknowledgements() {
        for expected in ["start: ok", "prepare: ok", "commit: ok", "abort: ok"] {
            for ending in ["\n", "\r\n"] {
                let mut input = Cursor::new(format!("{expected}{ending}next response\n"));
                read_response(&mut input, expected).unwrap();
                assert_eq!(input.position(), (expected.len() + ending.len()) as u64);
            }
            for malformed in [
                expected.to_owned(),
                format!("{expected} \n"),
                "wrong\n".into(),
            ] {
                assert!(read_response(&mut Cursor::new(malformed), expected).is_err());
            }
        }
        assert!(
            read_response(&mut Cursor::new(b"\xff\n"), "commit: ok")
                .unwrap_err()
                .contains("non-UTF-8")
        );
        assert!(
            read_response(&mut Cursor::new(b""), "commit: ok")
                .unwrap_err()
                .contains("unterminated")
        );
    }

    #[test]
    fn transaction_responses_bound_malformed_output() {
        let mut input = Cursor::new(vec![b'x'; 2 * 1024 * 1024]);
        assert!(
            read_response(&mut input, "prepare: ok")
                .unwrap_err()
                .contains("overlong")
        );
        assert_eq!(input.position(), MAX_RESPONSE_BYTES);

        let expected = "x".repeat(MAX_RESPONSE_BYTES as usize - 1);
        read_response(&mut Cursor::new(format!("{expected}\n")), &expected).unwrap();
        let expected = "x".repeat(MAX_RESPONSE_BYTES as usize);
        assert!(
            read_response(&mut Cursor::new(format!("{expected}\n")), &expected)
                .unwrap_err()
                .contains("overlong")
        );
    }
}
