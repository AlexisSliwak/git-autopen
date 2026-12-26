//! Stream the parent-first revision listing in bounded groups for the object reader.

use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};

use super::{BatchCatFile, Git, validate_oid};

impl Git {
    pub fn walk_revision_chunks(
        &self,
        tip: &str,
        visit: impl FnMut(Vec<String>) -> Result<(), String>,
    ) -> Result<(), String> {
        self.walk_edit_chunks(tip, None, &[], visit)
    }

    pub(crate) fn common_base(&self, ids: &[String]) -> Result<Option<String>, String> {
        if !(2..=128).contains(&ids.len()) {
            return Ok(None);
        }
        let mut args = vec!["merge-base", "--octopus"];
        for id in ids {
            validate_oid(id)?;
            args.push(id);
        }
        let result = self.capture(&args)?;
        // Missing objects and disconnected selections use the full walk,
        // which also gives the normal out-of-branch diagnostic.
        if !result.status.success() {
            return Ok(None);
        }
        super::parse_oid_output(result.stdout).map(Some)
    }

    pub(crate) fn reachable_count(&self, tip: &str) -> Result<usize, String> {
        validate_oid(tip)?;
        self.capture_text(&["rev-list", "--count", tip, "--"])?
            .parse()
            .map_err(|_| "Git returned an invalid reachable commit count.".into())
    }

    pub(crate) fn walk_edit_chunks(
        &self,
        tip: &str,
        anchor: Option<&str>,
        excluded: &[String],
        mut visit: impl FnMut(Vec<String>) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut command = self.command();
        command.args(["rev-list", "--reverse", "--topo-order"]);
        if let Some(anchor) = anchor {
            validate_oid(anchor)?;
            command.arg(format!("--ancestry-path={anchor}"));
        }
        command.arg(tip);
        if !excluded.is_empty() {
            command.arg("--not");
            for id in excluded {
                validate_oid(id)?;
                command.arg(id);
            }
        }
        let mut empty = true;
        let found = walk(command.arg("--"), tip, |chunk| {
            empty = false;
            visit(chunk)
        })?;
        // An unreachable selection can produce an empty range. Let the
        // planner diagnose it, but never accept a partial listing.
        if !found && (!empty || excluded.is_empty()) {
            return Err(format!("git rev-list omitted the branch tip {tip}"));
        }
        Ok(())
    }
}

fn walk(
    command: &mut Command,
    tip: &str,
    visit: impl FnMut(Vec<String>) -> Result<(), String>,
) -> Result<bool, String> {
    validate_oid(tip)?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start git rev-list: {error}"))?;
    let result = child
        .stdout
        .take()
        .ok_or_else(|| "could not open git rev-list output".to_owned())
        .and_then(|output| read_chunks(BufReader::new(output), tip, visit));
    if result.is_err() {
        // The producer may still be writing when the parser or visitor rejects a chunk.
        let _ = child.kill();
    }
    let status = child
        .wait()
        .map_err(|error| format!("could not wait for git rev-list: {error}"));
    let found_tip = result?;
    let status = status?;
    if !status.success() {
        return Err(format!(
            "could not enumerate commit history: git rev-list failed with {status}"
        ));
    }
    Ok(found_tip)
}

fn read_chunks(
    mut reader: impl BufRead,
    tip: &str,
    mut visit: impl FnMut(Vec<String>) -> Result<(), String>,
) -> Result<bool, String> {
    let record_limit = tip.len() + 2; // Allow both LF and CRLF.
    let mut found_tip = false;
    loop {
        let mut chunk = Vec::with_capacity(BatchCatFile::MAX_REQUESTS);
        for _ in 0..BatchCatFile::MAX_REQUESTS {
            let mut oid = String::with_capacity(record_limit);
            let size = reader
                .by_ref()
                .take(record_limit as u64)
                .read_line(&mut oid)
                .map_err(|error| format!("could not read git rev-list output: {error}"))?;
            if size == 0 {
                break;
            }
            if found_tip {
                return Err("git rev-list returned a commit after the branch tip".to_owned());
            }
            if oid.pop() != Some('\n') {
                return Err(
                    "git rev-list returned an overlong or unterminated object ID".to_owned(),
                );
            }
            if oid.ends_with('\r') {
                oid.pop();
            }
            validate_oid(&oid)?;
            if oid.len() != tip.len() {
                return Err(
                    "git rev-list returned an object ID for the wrong hash format".to_owned(),
                );
            }
            found_tip = oid == tip;
            chunk.push(oid);
        }
        let last = chunk.len() < BatchCatFile::MAX_REQUESTS;
        if !chunk.is_empty() {
            visit(chunk)?;
        }
        if last {
            return Ok(found_tip);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn preserves_order_and_bounds_revision_batches_for_both_object_formats() {
        for width in [40, 64] {
            for count in [
                1,
                BatchCatFile::MAX_REQUESTS,
                BatchCatFile::MAX_REQUESTS + 1,
            ] {
                let ids: Vec<_> = (0..count).map(|n| format!("{n:0width$x}")).collect();
                let tip = ids.last().unwrap();
                for ending in ["\n", "\r\n"] {
                    let input = ids.join(ending) + ending;
                    let reader = BufReader::with_capacity(5, Cursor::new(input));
                    let mut received = Vec::new();
                    let found_tip = read_chunks(reader, tip, |chunk| {
                        assert!(!chunk.is_empty() && chunk.len() <= BatchCatFile::MAX_REQUESTS);
                        received.extend(chunk);
                        Ok(())
                    })
                    .unwrap();
                    assert!(found_tip);
                    assert_eq!(received, ids);
                }
            }
        }
    }

    #[test]
    fn rejects_malformed_revision_output_and_detects_missing_tips() {
        let tip = "a".repeat(64);
        for malformed in [
            format!("{tip}\n{tip}\n").into_bytes(),
            format!("{}\n", "b".repeat(40)).into_bytes(),
            format!("{}\n", "x".repeat(64)).into_bytes(),
            tip.as_bytes().to_vec(),
            vec![0xff, b'\n'],
        ] {
            assert!(read_chunks(Cursor::new(malformed), &tip, |_| Ok(())).is_err());
        }
        for incomplete in [String::new(), format!("{}\n", "b".repeat(64))] {
            assert!(!read_chunks(Cursor::new(incomplete), &tip, |_| Ok(())).unwrap());
        }
        let mut overlong = Cursor::new(vec![b'a'; 1024 * 1024]);
        assert!(read_chunks(&mut overlong, &tip, |_| Ok(())).is_err());
        assert_eq!(overlong.position(), tip.len() as u64 + 2);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_failed_producer_even_after_a_valid_tip_and_stops_on_visitor_errors() {
        let tip = "f".repeat(40);
        let mut visited = false;
        let error = walk(
            Command::new("sh").args(["-c", "echo \"$1\"; exit 7", "fixture", &tip]),
            &tip,
            |_| {
                visited = true;
                Ok(())
            },
        )
        .unwrap_err();
        assert!(visited);
        assert!(error.contains("git rev-list failed"), "{error}");
        let error = walk(
            Command::new("sh").args([
                "-c",
                "i=0; while [ \"$i\" -lt 8192 ]; do echo \"$1\" || exit; i=$((i+1)); done",
                "fixture",
                &"a".repeat(40),
            ]),
            &tip,
            |_| Err("stop reading history".into()),
        )
        .unwrap_err();
        assert_eq!(error, "stop reading history");
    }
}
