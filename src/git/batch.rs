//! Persistent object reader: framing, allocation, and child-process lifetime.

use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout};

use super::{Git, validate_oid};
use crate::process::start_piped;

// A SHA-256 OID, type, decimal usize and line ending fit comfortably here.
// Bound malformed headers independently of the (unrestricted) object body.
const MAX_HEADER_BYTES: u64 = 128;

pub struct BatchCatFile {
    child: Child,
    stdout: BufReader<ChildStdout>,
    response_header: Vec<u8>,
    commit_headers: Vec<u8>,
    pending: usize,
}

impl Git {
    /// Read a single preview without letting an arbitrarily long tail block
    /// following requests. Batched walks must always consume every record.
    pub(super) fn preview_object(
        &self,
        slot: &mut Option<BatchCatFile>,
        oid: &str,
        kind: &str,
        limit: usize,
    ) -> Result<(usize, Vec<u8>, bool), String> {
        const MAX_DRAIN: usize = 1024 * 1024;
        let batch = self.reader(slot)?;
        batch.queue_commits(&[oid])?;
        let (size, content) = batch.prefix_body(oid, kind, limit)?;
        let rest = size - content.len();
        if rest > MAX_DRAIN {
            // Drop terminates the child before waiting on its unfinished pipe.
            *slot = None;
        } else {
            batch.finish_prefix(oid, kind, rest)?;
        }
        Ok((size, content, rest != 0))
    }
}

impl BatchCatFile {
    pub const MAX_REQUESTS: usize = 128;

    pub(super) fn start(git: &Git) -> Result<BatchCatFile, String> {
        let mut command = git.command();
        if git.repository.is_some() {
            // The pinned directories are absolute. A long-lived child must not
            // inherit a worktree as its Windows working directory.
            command.current_dir(std::env::current_dir().map_err(|error| error.to_string())?);
        }
        let (child, stdout) = start_piped(
            command.args(["cat-file", "--batch-command", "--buffer"]),
            "git cat-file",
        )?;
        Ok(Self {
            child,
            stdout,
            response_header: Vec::new(),
            commit_headers: Vec::new(),
            pending: 0,
        })
    }

    pub fn queue_commits(&mut self, oids: &[&str]) -> Result<(), String> {
        self.queue("contents", oids)
    }

    fn queue(&mut self, operation: &str, oids: &[&str]) -> Result<(), String> {
        if self.pending != 0 {
            return Err("git cat-file still has unread commits".to_owned());
        }
        if oids.len() > Self::MAX_REQUESTS {
            return Err(format!(
                "git cat-file accepts at most {} queued commits",
                Self::MAX_REQUESTS
            ));
        }
        if oids.is_empty() {
            return Ok(());
        }
        let mut request = String::new();
        for oid in oids {
            validate_oid(oid)?;
            request.push_str(operation);
            request.push(' ');
            request.push_str(oid);
            request.push('\n');
        }
        // With --buffer Git queues these commands until flush, so it cannot
        // block writing an object while we are still sending this request.
        // Bodies are then consumed one at a time, irrespective of their size.
        request.push_str("flush\n");
        let stdin = self
            .child
            .stdin
            .as_mut()
            .ok_or_else(|| "git cat-file input is closed".to_owned())?;
        stdin
            .write_all(request.as_bytes())
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("could not query git cat-file: {error}"))?;
        self.pending = oids.len();
        Ok(())
    }

    pub fn read_commit(&mut self, oid: &str) -> Result<Vec<u8>, String> {
        self.read_object(oid, "commit", usize::MAX)
    }

    pub(super) fn read_object(
        &mut self,
        oid: &str,
        kind: &str,
        limit: usize,
    ) -> Result<Vec<u8>, String> {
        let size = self.read_size(oid, kind)?;
        if size > limit {
            return Err(format!("The {kind} {oid} is too large to safely rebuild."));
        }
        let mut content = Vec::new();
        content.try_reserve_exact(size).map_err(|error| {
            format!("could not allocate {size} bytes for {kind} {oid}: {error}")
        })?;
        // Reserve the final capacity once, but initialize bytes only as they
        // arrive. A truncated response can advertise a much larger body.
        self.stdout
            .by_ref()
            .take(size as u64)
            .read_to_end(&mut content)
            .map_err(|error| format!("could not read {kind} {oid}: {error}"))?;
        if content.len() != size {
            return Err(format!(
                "could not read {kind} {oid}: unexpected end of {kind} body"
            ));
        }
        self.finish_content(oid)?;
        Ok(content)
    }

    pub fn read_commit_headers(&mut self, oid: &str) -> Result<&[u8], String> {
        let size = self.read_size(oid, "commit")?;
        read_headers_and_drain(&mut self.stdout, size, &mut self.commit_headers)
            .map_err(|error| format!("could not read commit {oid}: {error}"))?;
        self.finish_content(oid)?;
        Ok(&self.commit_headers)
    }

    /// Read the headers first. Keep the whole commit only when `inspect` asks
    /// for it and the advertised size is at most `max_body`. Otherwise drain it.
    /// Either way the next queued commit can follow.
    pub(crate) fn read_commit_headers_or_body<T>(
        &mut self,
        oid: &str,
        max_body: usize,
        inspect: impl FnOnce(&[u8]) -> Result<(T, bool), String>,
    ) -> Result<(T, Option<Vec<u8>>), String> {
        let size = self.read_size(oid, "commit")?;
        let failed = |error| format!("could not read commit {oid}: {error}");
        let rest =
            read_headers(&mut self.stdout, size, &mut self.commit_headers).map_err(failed)?;
        let (value, wanted) = inspect(&self.commit_headers)?;
        let body = if wanted && size <= max_body {
            Some(read_rest(&mut self.stdout, size, &self.commit_headers).map_err(failed)?)
        } else {
            drain(&mut self.stdout, rest).map_err(failed)?;
            None
        };
        self.finish_content(oid)?;
        Ok((value, body))
    }

    /// A maliciously large message must not consume a graph page's entire
    /// memory budget. Drain the full record to preserve batch framing.
    pub(crate) fn read_prefix(
        &mut self,
        oid: &str,
        limit: usize,
    ) -> Result<(Vec<u8>, bool), String> {
        let (size, bytes) = self.prefix_body(oid, "commit", limit)?;
        self.finish_prefix(oid, "commit", size - bytes.len())?;
        Ok((bytes, size > limit))
    }

    fn prefix_body(
        &mut self,
        oid: &str,
        kind: &str,
        limit: usize,
    ) -> Result<(usize, Vec<u8>), String> {
        let size = self.read_size(oid, kind)?;
        let mut content = vec![0; size.min(limit)];
        self.stdout
            .read_exact(&mut content)
            .map_err(|error| format!("Could not read {kind} {oid}: {error}"))?;
        Ok((size, content))
    }

    fn finish_prefix(&mut self, oid: &str, kind: &str, rest: usize) -> Result<(), String> {
        let rest = rest as u64;
        if std::io::copy(&mut self.stdout.by_ref().take(rest), &mut std::io::sink())
            .map_err(|error| format!("Could not read {kind} {oid}: {error}"))?
            != rest
        {
            return Err(format!("Unexpected end of {kind} {oid}."));
        }
        self.finish_content(oid)
    }

    pub fn info(&mut self, oid: &str) -> Result<(String, usize), String> {
        self.queue("info", &[oid])?;
        let (kind, size) = self.header(oid)?;
        let result = (kind.to_owned(), size);
        self.pending -= 1;
        Ok(result)
    }

    pub(super) fn expect(&mut self, oid: &str, kind: &str) -> Result<(), String> {
        if self.info(oid)?.0 != kind {
            return Err(format!("The selected object is not a {kind}."));
        }
        Ok(())
    }

    fn read_size(&mut self, oid: &str, kind: &str) -> Result<usize, String> {
        if self.pending == 0 {
            self.queue_commits(&[oid])?;
        }
        let (actual, size) = self.header(oid)?;
        if actual != kind {
            return Err(format!("The selected object is not a {kind}."));
        }
        Ok(size)
    }

    fn header(&mut self, oid: &str) -> Result<(&str, usize), String> {
        let header = &mut self.response_header;
        header.clear();
        self.stdout
            .by_ref()
            .take(MAX_HEADER_BYTES)
            .read_until(b'\n', header)
            .map_err(|error| format!("could not read git cat-file header: {error}"))?;
        if header.len() as u64 == MAX_HEADER_BYTES && header.last() != Some(&b'\n') {
            return Err(format!(
                "git cat-file returned an overlong header for {oid}"
            ));
        }
        if header.pop() != Some(b'\n') {
            return Err("git cat-file returned an unterminated header".to_owned());
        }
        if header.last() == Some(&b'\r') {
            header.pop();
        }
        let header = std::str::from_utf8(header)
            .map_err(|_| "git cat-file returned a non-UTF-8 header".to_owned())?;
        if header.strip_suffix(" missing") == Some(oid) {
            return Err("The requested object is unavailable locally.".into());
        }
        let mut fields = header.split_whitespace();
        let unexpected = || format!("git cat-file returned an unexpected header: {header}");
        let (Some(response_oid), Some(response_kind), Some(size), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(unexpected());
        };
        if !response_oid.eq_ignore_ascii_case(oid)
            || !matches!(response_kind, "commit" | "tree" | "blob" | "tag")
        {
            return Err(unexpected());
        }
        let size = size
            .parse()
            .map_err(|_| format!("git cat-file returned an invalid size: {size}"))?;
        Ok((response_kind, size))
    }

    fn finish_content(&mut self, oid: &str) -> Result<(), String> {
        let mut separator = [0];
        self.stdout
            .read_exact(&mut separator)
            .map_err(|error| format!("could not finish reading object {oid}: {error}"))?;
        if separator != *b"\n" {
            return Err("git cat-file returned a malformed object separator".to_owned());
        }
        self.pending -= 1;
        Ok(())
    }
}

const TRUNCATED: &str = "unexpected end of commit body";

fn read_headers_and_drain(
    reader: &mut impl BufRead,
    size: usize,
    headers: &mut Vec<u8>,
) -> Result<(), String> {
    let rest = read_headers(reader, size, headers)?;
    drain(reader, rest)
}

// Preserve the header terminator for the same metadata parser used by full
// commits. Return how much of the advertised body follows it.
fn read_headers(
    reader: &mut impl BufRead,
    size: usize,
    headers: &mut Vec<u8>,
) -> Result<usize, String> {
    headers.clear();
    let mut remaining = size;
    while remaining != 0 {
        let buffer = match reader.fill_buf() {
            Ok(buffer) => buffer,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.to_string()),
        };
        let count = remaining.min(buffer.len());
        if count == 0 {
            return Err(TRUNCATED.to_owned());
        }
        let chunk = &buffer[..count];
        let end = if headers.last() == Some(&b'\n') && chunk[0] == b'\n' {
            Some(1)
        } else {
            chunk
                .windows(2)
                .position(|pair| pair == b"\n\n")
                .map(|index| index + 2)
        };
        let retain = end.unwrap_or(count);
        headers
            .try_reserve(retain)
            .map_err(|error| format!("could not allocate commit headers: {error}"))?;
        headers.extend_from_slice(&chunk[..retain]);
        reader.consume(retain);
        remaining -= retain;
        if end.is_some() {
            break;
        }
    }
    Ok(remaining)
}

fn drain(reader: &mut impl BufRead, mut remaining: usize) -> Result<(), String> {
    while remaining != 0 {
        let available = match reader.fill_buf() {
            Ok(buffer) => buffer.len(),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.to_string()),
        };
        if available == 0 {
            return Err(TRUNCATED.to_owned());
        }
        let count = remaining.min(available);
        reader.consume(count);
        remaining -= count;
    }
    Ok(())
}

// Reserve the final capacity once, but initialize bytes only as they arrive.
fn read_rest(reader: &mut impl BufRead, size: usize, headers: &[u8]) -> Result<Vec<u8>, String> {
    let mut content = Vec::new();
    content
        .try_reserve_exact(size)
        .map_err(|error| format!("could not allocate {size} bytes: {error}"))?;
    content.extend_from_slice(headers);
    reader
        .take((size - headers.len()) as u64)
        .read_to_end(&mut content)
        .map_err(|error| error.to_string())?;
    if content.len() != size {
        return Err(TRUNCATED.to_owned());
    }
    Ok(content)
}

impl Drop for BatchCatFile {
    fn drop(&mut self) {
        self.child.stdin.take();
        // On a framing/read error the child can still be blocked writing a body.
        // Terminate it before waiting instead of waiting on an undrained pipe.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, process::Command};

    #[test]
    fn batch_child() {
        let Ok(mode) = env::var("GIT_AUTOPEN_BATCH_TEST_CHILD") else {
            return;
        };
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_secs(5));
            std::process::exit(86);
        });
        let read_requests = || {
            let mut requests = Vec::new();
            loop {
                let mut request = String::new();
                if std::io::stdin().read_line(&mut request).unwrap() == 0 {
                    assert!(requests.is_empty());
                    return requests;
                }
                if request == "flush\n" {
                    return requests;
                }
                requests.push(
                    request
                        .trim_end()
                        .strip_prefix("contents ")
                        .unwrap()
                        .to_owned(),
                );
            }
        };
        if matches!(
            mode.as_str(),
            "queued-valid" | "queued-large" | "queued-headers"
        ) {
            loop {
                let requests = read_requests();
                if requests.is_empty() {
                    break;
                }
                for oid in requests {
                    let content = if mode == "queued-headers" {
                        let mut content = b"unknown preserved\n continuation\n\n".to_vec();
                        content.extend_from_slice(&vec![0xff; 2 * 1024 * 1024]);
                        content
                    } else if mode == "queued-large" {
                        vec![b'x'; 2 * 1024 * 1024]
                    } else {
                        oid.as_bytes().to_vec()
                    };
                    println!("{oid} commit {}", content.len());
                    std::io::stdout().write_all(&content).unwrap();
                    println!();
                }
                std::io::stdout().flush().unwrap();
            }
            std::process::exit(0);
        }
        let requests = read_requests();
        let oid = &requests[0];
        match mode.as_str() {
            "queued-truncated" => {
                print!("{oid} commit 1\nx\n{} commit 10\nx", requests[1]);
            }
            "tree" => print!("{oid} tree 3\na\0b\n"),
            "wrong-oid" => print!("{} commit 1\nx\n", "b".repeat(40)),
            "bad-type" => {
                println!("{oid} blob 2097152");
                std::io::stdout().write_all(&vec![b'x'; 2097152]).unwrap();
            }
            "truncated" => print!("{oid} commit 10\nx"),
            "headers-truncated" => print!("{oid} commit 100\nheader value\n\nshort"),
            "large-truncated" => println!("{oid} commit 134217728"),
            "oversized" => println!("{oid} commit {}", usize::MAX),
            "overlong-header" => {
                std::io::stdout().write_all(&vec![b'x'; 2097152]).unwrap();
            }
            "bad-separator" => print!("{oid} commit 1\nx!"),
            "large-valid" => {
                println!("{oid} commit 2097152");
                std::io::stdout().write_all(&vec![b'x'; 2097152]).unwrap();
                println!();
            }
            _ => print!("{oid} commit 1\nx\n"),
        }
        std::io::stdout().flush().unwrap();
        std::process::exit(0);
    }

    fn fixture(mode: &str) -> BatchCatFile {
        let (child, mut stdout) = start_piped(
            Command::new(env::current_exe().unwrap())
                .args([
                    "--exact",
                    "git::batch::tests::batch_child",
                    "--nocapture",
                    "--quiet",
                ])
                .env("GIT_AUTOPEN_BATCH_TEST_CHILD", mode)
                .stderr(std::process::Stdio::null()),
            "batch fixture",
        )
        .unwrap();
        // The test harness announces its run before invoking the fixture.
        let mut line = String::new();
        while !line.contains("running 1 test") {
            line.clear();
            assert_ne!(stdout.read_line(&mut line).unwrap(), 0);
        }
        BatchCatFile {
            child,
            stdout,
            response_header: Vec::new(),
            commit_headers: Vec::new(),
            pending: 0,
        }
    }

    #[test]
    fn batch_reader_rejects_wrong_objects_and_reaps_failed_children() {
        for mode in [
            "valid",
            "sha256",
            "wrong-oid",
            "bad-type",
            "truncated",
            "oversized",
            "overlong-header",
            "bad-separator",
            "large-valid",
        ] {
            let mut batch = fixture(mode);
            let oid = "a".repeat(if mode == "sha256" { 64 } else { 40 });
            let result = batch.read_commit(&oid);
            if matches!(mode, "valid" | "sha256") {
                assert_eq!(result.unwrap(), b"x");
            } else if mode == "large-valid" {
                assert_eq!(result.unwrap(), vec![b'x'; 2097152]);
            } else if mode == "overlong-header" {
                assert!(result.unwrap_err().contains("overlong header"));
            } else {
                assert!(result.is_err(), "accepted {mode}");
            }
            let start = std::time::Instant::now();
            drop(batch);
            assert!(
                start.elapsed() < std::time::Duration::from_secs(4),
                "blocked dropping {mode}"
            );
        }
    }

    #[test]
    fn tree_reads_require_exact_type_and_enforce_the_limit_before_allocation() {
        let oid = "a".repeat(64);
        assert_eq!(
            fixture("tree").read_object(&oid, "tree", 3).unwrap(),
            b"a\0b"
        );
        assert!(fixture("valid").read_object(&oid, "tree", 3).is_err());
        assert!(fixture("tree").read_commit(&oid).is_err());
        assert!(
            fixture("tree")
                .read_object(&oid, "tree", 2)
                .unwrap_err()
                .contains("too large")
        );
    }

    #[test]
    fn full_read_reports_truncated_large_body_with_its_oid() {
        let oid = "c".repeat(64);
        let mut batch = fixture("large-truncated");
        let error = batch.read_commit(&oid).unwrap_err();
        assert!(error.contains(&oid));
        assert!(error.contains("unexpected end of commit body"), "{error}");
    }

    #[test]
    fn queued_reads_preserve_order_and_resume_after_draining() {
        for width in [40, 64] {
            let mut batch = fixture("queued-valid");
            let oids: Vec<_> = (0..BatchCatFile::MAX_REQUESTS)
                .map(|index| format!("{index:0width$x}"))
                .collect();
            let requests: Vec<_> = oids.iter().map(String::as_str).collect();
            batch.queue_commits(&[]).unwrap();
            assert!(batch.queue_commits(&vec![requests[0]; 129]).is_err());
            assert!(batch.queue_commits(&[requests[0], "invalid"]).is_err());
            batch.queue_commits(&requests).unwrap();
            assert!(batch.queue_commits(&[requests[0]]).is_err());
            for oid in &oids {
                assert_eq!(batch.read_commit(oid).unwrap(), oid.as_bytes());
            }
            batch.queue_commits(&requests[..2]).unwrap();
            for oid in &oids[..2] {
                assert_eq!(batch.read_commit(oid).unwrap(), oid.as_bytes());
            }
            assert_eq!(batch.read_commit(&oids[0]).unwrap(), oids[0].as_bytes());
        }
    }

    #[test]
    fn queued_reads_reject_wrong_order_and_drop_undrained_large_bodies() {
        let first = "a".repeat(40);
        let second = "b".repeat(40);
        let mut batch = fixture("queued-valid");
        batch.queue_commits(&[&first, &second]).unwrap();
        assert!(batch.read_commit(&second).is_err());
        drop(batch);

        let mut batch = fixture("queued-large");
        batch.queue_commits(&[&first, &second, &first]).unwrap();
        for oid in [&first, &second, &first] {
            assert_eq!(batch.read_commit(oid).unwrap(), vec![b'x'; 2097152]);
        }
        batch.queue_commits(&[&first, &second, &first]).unwrap();
        assert_eq!(batch.read_commit(&first).unwrap(), vec![b'x'; 2097152]);
        // The next queued body is larger than a pipe. An early planning failure
        // must still terminate and reap Git instead of waiting for its output.
        let start = std::time::Instant::now();
        drop(batch);
        assert!(start.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn queued_reads_reject_a_truncated_later_response() {
        let first = "a".repeat(40);
        let second = "b".repeat(40);
        let mut batch = fixture("queued-truncated");
        batch.queue_commits(&[&first, &second]).unwrap();
        assert_eq!(batch.read_commit(&first).unwrap(), b"x");
        assert!(batch.read_commit(&second).unwrap_err().contains(&second));
    }
    #[test]
    fn header_reads_preserve_prefix_and_drain_exact_size_at_every_buffer_boundary() {
        let samples: Vec<Vec<u8>> = vec![
            Vec::new(),
            b"x".to_vec(),
            b"\n".to_vec(),
            b"\n\n".to_vec(),
            b"header one\n folded\nunknown \xff\n\n\0\xffmessage\n\n".to_vec(),
            [vec![b'x'; 16384], b"\n\n".to_vec(), vec![0xff; 131072]].concat(),
            vec![b'x'; 16384],
        ];
        for content in samples {
            let end = content
                .windows(2)
                .position(|pair| pair == b"\n\n")
                .map_or(content.len(), |index| index + 2);
            for capacity in [1, 2, 3, 7, 31, 8192] {
                let mut bytes = content.clone();
                bytes.extend_from_slice(b"NEXT RESPONSE");
                let mut reader = BufReader::with_capacity(capacity, std::io::Cursor::new(bytes));
                let mut retained = b"previous commit".to_vec();
                read_headers_and_drain(&mut reader, content.len(), &mut retained).unwrap();
                assert_eq!(retained, content[..end]);
                let mut remaining = Vec::new();
                reader.read_to_end(&mut remaining).unwrap();
                assert_eq!(remaining, b"NEXT RESPONSE");

                // Keeping the body yields the exact record and stops there.
                let mut bytes = content.clone();
                bytes.extend_from_slice(b"NEXT RESPONSE");
                let mut reader = BufReader::with_capacity(capacity, std::io::Cursor::new(bytes));
                let rest = read_headers(&mut reader, content.len(), &mut retained).unwrap();
                assert_eq!(retained, content[..end]);
                assert_eq!(rest, content.len() - end);
                let body = read_rest(&mut reader, content.len(), &retained).unwrap();
                assert_eq!(body, content);
                remaining.clear();
                reader.read_to_end(&mut remaining).unwrap();
                assert_eq!(remaining, b"NEXT RESPONSE");
            }
        }
    }

    #[test]
    fn header_reads_reject_truncation_even_after_header_terminator() {
        for content in [b"header\n\nbody".as_slice(), b"header", b""] {
            let mut reader = BufReader::with_capacity(3, std::io::Cursor::new(content));
            assert!(
                read_headers_and_drain(&mut reader, content.len() + 1, &mut Vec::new()).is_err()
            );
            let mut reader = BufReader::with_capacity(3, std::io::Cursor::new(content));
            let mut headers = Vec::new();
            let kept = read_headers(&mut reader, content.len() + 1, &mut headers)
                .and_then(|_| read_rest(&mut reader, content.len() + 1, &headers));
            assert_eq!(kept.unwrap_err(), TRUNCATED);
        }
        for mode in [
            "wrong-oid",
            "bad-type",
            "truncated",
            "headers-truncated",
            "oversized",
            "overlong-header",
            "bad-separator",
        ] {
            let mut batch = fixture(mode);
            assert!(
                batch.read_commit_headers(&"a".repeat(40)).is_err(),
                "accepted {mode}"
            );
            drop(batch);
            for wanted in [false, true] {
                let result =
                    fixture(mode).read_commit_headers_or_body(&"a".repeat(40), usize::MAX, |_| {
                        Ok(((), wanted))
                    });
                assert!(
                    result.is_err(),
                    "accepted {mode}, keeping the body: {wanted}"
                );
            }
        }
    }

    #[test]
    fn one_read_returns_headers_and_only_a_wanted_body_within_the_limit() {
        let first = "a".repeat(40);
        let second = "b".repeat(40);
        let headers = b"unknown preserved\n continuation\n\n";
        let size = headers.len() + 2 * 1024 * 1024;
        let mut batch = fixture("queued-headers");
        batch
            .queue_commits(&[&first, &second, &first, &second])
            .unwrap();
        for (oid, limit, wanted, kept) in [
            (&first, size, true, true),
            (&second, size - 1, true, false),
            (&first, size, false, false),
            (&second, usize::MAX, true, true),
        ] {
            let (seen, body) = batch
                .read_commit_headers_or_body(oid, limit, |raw| Ok((raw.to_vec(), wanted)))
                .unwrap();
            assert_eq!(seen, headers);
            assert_eq!(body.is_some(), kept, "limit {limit}, wanted {wanted}");
            if let Some(body) = body {
                assert_eq!(body.len(), size);
                assert_eq!(&body[..headers.len()], headers);
                assert!(body[headers.len()..].iter().all(|byte| *byte == 0xff));
            }
        }
        // A rejected header fails the read. The reader is then discarded with
        // an undrained body, which must not block.
        let error = batch
            .read_commit_headers_or_body(&first, size, |_| Err::<((), bool), _>("rejected".into()))
            .unwrap_err();
        assert_eq!(error, "rejected");
        let start = std::time::Instant::now();
        drop(batch);
        assert!(start.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn queued_header_reads_drain_large_messages_and_can_mix_with_full_reads() {
        let first = "a".repeat(40);
        let second = "b".repeat(40);
        let headers = b"unknown preserved\n continuation\n\n";
        let mut batch = fixture("queued-headers");
        batch.queue_commits(&[&first, &second, &first]).unwrap();
        assert_eq!(batch.read_commit_headers(&first).unwrap(), headers);
        let full = batch.read_commit(&second).unwrap();
        assert_eq!(&full[..headers.len()], headers);
        assert_eq!(&full[headers.len()..], vec![0xff; 2 * 1024 * 1024]);
        assert_eq!(batch.read_commit_headers(&first).unwrap(), headers);
        assert_eq!(batch.read_commit_headers(&second).unwrap(), headers);
    }
    #[test]
    fn header_reads_retry_interrupted_io_before_headers_and_while_draining() {
        struct InterruptedReader {
            inner: BufReader<std::io::Cursor<Vec<u8>>>,
            calls: usize,
            error_kind: std::io::ErrorKind,
        }
        impl Read for InterruptedReader {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                let count = self.fill_buf()?.read(buffer)?;
                self.consume(count);
                Ok(count)
            }
        }
        impl BufRead for InterruptedReader {
            fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
                let call = self.calls;
                self.calls += 1;
                if matches!(call, 0 | 3) {
                    return Err(std::io::Error::new(self.error_kind, "injected read error"));
                }
                self.inner.fill_buf()
            }
            fn consume(&mut self, amount: usize) {
                self.inner.consume(amount);
            }
        }
        let content = b"x y\n\nabcdefghijk";
        for error_kind in [std::io::ErrorKind::Interrupted, std::io::ErrorKind::Other] {
            let mut reader = InterruptedReader {
                inner: BufReader::with_capacity(4, std::io::Cursor::new(content.to_vec())),
                calls: 0,
                error_kind,
            };
            let mut headers = Vec::new();
            let result = read_headers_and_drain(&mut reader, content.len(), &mut headers);
            if error_kind == std::io::ErrorKind::Interrupted {
                result.unwrap();
                assert_eq!(headers, b"x y\n\n");
                assert!(reader.calls > 4);
                assert!(reader.fill_buf().unwrap().is_empty());
            } else {
                assert!(result.unwrap_err().contains("injected read error"));
                assert_eq!(reader.calls, 1);
            }

            // The same interruptions while keeping the body.
            let mut reader = InterruptedReader {
                inner: BufReader::with_capacity(4, std::io::Cursor::new(content.to_vec())),
                calls: 0,
                error_kind,
            };
            let result = read_headers(&mut reader, content.len(), &mut headers)
                .and_then(|_| read_rest(&mut reader, content.len(), &headers));
            if error_kind == std::io::ErrorKind::Interrupted {
                assert_eq!(result.unwrap(), content);
                assert!(reader.calls > 4);
            } else {
                assert!(result.unwrap_err().contains("injected read error"));
            }
        }
    }
}
