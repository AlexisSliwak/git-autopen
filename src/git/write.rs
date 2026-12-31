//! Stream undeltified objects into a single pack. Git installs the pack only
//! after validating the trailer, so readers must wait for finish().
use std::io::{self, BufWriter, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::thread::{self, JoinHandle};

use super::Git;
use crate::crypto::{Sha1, Sha256, git_object_id, hex, zlib_stored};

enum Checksum {
    Sha1(Sha1),
    Sha256(Sha256),
}

impl Checksum {
    fn update(&mut self, bytes: &[u8]) {
        match self {
            Self::Sha1(h) => h.update(bytes),
            Self::Sha256(h) => h.update(bytes),
        }
    }
    fn finalize(self) -> Vec<u8> {
        match self {
            Self::Sha1(h) => h.finalize().to_vec(),
            Self::Sha256(h) => h.finalize().to_vec(),
        }
    }
}

type Reader = JoinHandle<io::Result<Vec<u8>>>;

// Drain even oversized responses. Either pipe might fill before Git reads
// another byte from stdin, including during an early failure.
fn drain(mut pipe: impl Read + Send + 'static, limit: u64) -> Result<Reader, String> {
    thread::Builder::new()
        .spawn(move || {
            let mut data = Vec::new();
            pipe.by_ref().take(limit).read_to_end(&mut data)?;
            io::copy(&mut pipe, &mut io::sink())?;
            Ok(data)
        })
        .map_err(|e| format!("could not start index-pack reader: {e}"))
}

fn collect(handle: &mut Option<Reader>) -> Result<Vec<u8>, String> {
    handle
        .take()
        .ok_or("index-pack reader is closed")?
        .join()
        .map_err(|_| "index-pack reader stopped")?
        .map_err(|e| format!("could not read index-pack response: {e}"))
}

/// Keep newly installed objects reachable by Git maintenance until the ref
/// transaction has finished. Never remove a marker owned by another writer.
#[must_use]
pub(crate) struct PackKeep {
    path: PathBuf,
    marker: String,
}

impl PackKeep {
    fn owned(&self) -> bool {
        let Ok(metadata) = self.path.symlink_metadata() else {
            return false;
        };
        if !metadata.is_file() || metadata.len() != self.marker.len() as u64 {
            return false;
        }
        let mut bytes = Vec::new();
        std::fs::File::open(&self.path)
            .and_then(|file| file.take(metadata.len() + 1).read_to_end(&mut bytes))
            .is_ok()
            && bytes == self.marker.as_bytes()
    }
}

impl Drop for PackKeep {
    fn drop(&mut self) {
        if self.owned() {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

struct IndexPack {
    marker: String,
    directory: PathBuf,
    child: Child,
    input: Option<BufWriter<ChildStdin>>,
    output: Option<Reader>,
    diagnostics: Option<Reader>,
}

impl IndexPack {
    fn start(git: &Git, directory: Option<PathBuf>) -> Result<Self, String> {
        let directory = match directory {
            Some(path) => path,
            None => {
                let path = git.capture(&[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-path",
                    "objects/pack",
                ])?;
                super::check_status(&path, "could not locate the Git pack directory")?;
                super::path_from_output(path.stdout)?
            }
        };
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "could not timestamp the Git pack marker")?
            .as_nanos();
        let marker = format!("git-autopen rewrite {}-{stamp}", std::process::id());
        let mut command = git.command();
        #[cfg(windows)]
        command.args(["-c", "core.longpaths=true"]);
        let child = command
            .args(["index-pack", "--stdin"])
            .arg(format!("--keep={marker}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not start git index-pack: {e}"))?;
        // Install the cleanup guard before taking pipes or starting threads.
        let mut process = Self {
            marker,
            directory,
            child,
            input: None,
            output: None,
            diagnostics: None,
        };
        let stdin = process
            .child
            .stdin
            .take()
            .ok_or("missing index-pack stdin")?;
        process.input = Some(BufWriter::with_capacity(64 * 1024, stdin));
        process.output = Some(drain(
            process
                .child
                .stdout
                .take()
                .ok_or("missing index-pack stdout")?,
            5 + 64 + 2,
        )?);
        process.diagnostics = Some(drain(
            process
                .child
                .stderr
                .take()
                .ok_or("missing index-pack stderr")?,
            8192,
        )?);
        Ok(process)
    }

    fn send(&mut self, data: &[u8], last: bool) -> Result<(), String> {
        let input = self.input.as_mut().ok_or("index-pack input is closed")?;
        let result = input
            .write_all(data)
            .and_then(|()| if last { input.flush() } else { Ok(()) });
        if let Err(error) = result {
            self.abort();
            let detail = collect(&mut self.diagnostics).unwrap_or_default();
            return Err(format!(
                "could not write to git index-pack: {error} {}",
                String::from_utf8_lossy(&detail).trim()
            ));
        }
        Ok(())
    }

    fn finish(mut self, trailer: &[u8]) -> Result<PackKeep, String> {
        // Derive the path from our own checksum, even if Git's acknowledgement
        // is missing or malformed after it installed the pack.
        let keep = PackKeep {
            path: self.directory.join(format!("pack-{}.keep", hex(trailer))),
            marker: format!("{}\n", self.marker),
        };
        self.send(trailer, true)?;
        self.input.take();
        let status = self
            .child
            .wait()
            .map_err(|e| format!("could not wait for git index-pack: {e}"))?;
        let detail = collect(&mut self.diagnostics)?;
        let response = collect(&mut self.output)?;
        if !status.success() {
            return Err(format!(
                "git index-pack failed with {status}: {}",
                String::from_utf8_lossy(&detail).trim()
            ));
        }
        validate_response(&response, trailer)?;
        if !keep.owned() {
            return Err(
                "The Git pack lost its protection before publication. No refs were changed.".into(),
            );
        }
        Ok(keep)
    }

    fn abort(&mut self) {
        // Discard buffered bytes without attempting a possibly blocking flush.
        if let Some(input) = self.input.take() {
            drop(input.into_parts());
        }
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for IndexPack {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            self.abort();
        }
        for reader in [self.output.take(), self.diagnostics.take()]
            .into_iter()
            .flatten()
        {
            let _ = reader.join();
        }
    }
}

fn validate_response(response: &[u8], trailer: &[u8]) -> Result<(), String> {
    if response == format!("pack\t{}\n", hex(trailer)).as_bytes() {
        return Err(
            "This pack is already protected by another Git operation. No refs were changed.".into(),
        );
    }
    if response != format!("keep\t{}\n", hex(trailer)).as_bytes() {
        return Err("git index-pack did not confirm the expected pack checksum".into());
    }
    Ok(())
}

fn pack_header(count: usize) -> Result<[u8; 12], String> {
    let count = u32::try_from(count)
        .ok()
        .filter(|n| *n != 0)
        .ok_or("invalid pack object count")?;
    let mut header = *b"PACK\0\0\0\x02\0\0\0\0";
    header[8..].copy_from_slice(&count.to_be_bytes());
    Ok(header)
}

fn entry_header(kind: u8, mut size: usize, out: &mut Vec<u8>) {
    let mut byte = (kind << 4) | (size as u8 & 15);
    size >>= 4;
    while size != 0 {
        out.push(byte | 0x80);
        byte = size as u8 & 127;
        size >>= 7;
    }
    out.push(byte);
}

pub struct CommitWriter<'a> {
    git: &'a Git,
    // Known from the safety check when Git could report it on one line.
    directory: Option<PathBuf>,
    process: Option<IndexPack>,
    checksum: Checksum,
    buffer: Vec<u8>,
    remaining: usize,
}

impl<'a> CommitWriter<'a> {
    pub(super) fn start(
        git: &'a Git,
        oid_len: usize,
        expected_objects: usize,
        directory: Option<PathBuf>,
    ) -> Result<Self, String> {
        let checksum = match oid_len {
            40 => Checksum::Sha1(Sha1::new()),
            64 => Checksum::Sha256(Sha256::new()),
            _ => return Err("unsupported pack object ID length".into()),
        };
        let header = pack_header(expected_objects)?;
        Ok(Self {
            git,
            directory,
            process: None,
            checksum,
            buffer: header.to_vec(),
            remaining: expected_objects,
        })
    }

    pub fn write_commit(&mut self, content: &[u8]) -> Result<String, String> {
        self.write_object(1, b"commit", content)
    }

    pub(super) fn write_tree(&mut self, content: &[u8]) -> Result<String, String> {
        self.write_object(2, b"tree", content)
    }

    fn write_object(&mut self, kind: u8, name: &[u8], content: &[u8]) -> Result<String, String> {
        if self.remaining == 0 {
            return Err("too many objects for the planned pack".into());
        }
        let oid = git_object_id(name, content, matches!(self.checksum, Checksum::Sha256(_)));
        entry_header(kind, content.len(), &mut self.buffer);
        // Git opens a temporary pack even before reading the header. Delay
        // startup until the first full buffer or a complete smaller pack.
        zlib_stored(content, |block| {
            if self.buffer.len() + block.len() > 64 * 1024 {
                self.send_entries()?;
            }
            self.buffer.extend_from_slice(block);
            Ok::<_, String>(())
        })?;
        self.remaining -= 1;
        Ok(oid)
    }

    fn send_entries(&mut self) -> Result<(), String> {
        let process = match &mut self.process {
            Some(process) => process,
            None => self
                .process
                .insert(IndexPack::start(self.git, self.directory.take())?),
        };
        process.send(&self.buffer, false)?;
        self.checksum.update(&self.buffer);
        self.buffer.clear();
        Ok(())
    }

    pub(crate) fn finish(mut self) -> Result<PackKeep, String> {
        if self.remaining != 0 {
            return Err(format!(
                "pack is missing {} planned objects",
                self.remaining
            ));
        }
        if !self.buffer.is_empty() {
            self.send_entries()?;
        }
        self.process
            .ok_or("pack writer did not start")?
            .finish(&self.checksum.finalize())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_counts_and_variable_length_sizes() {
        assert!(pack_header(0).is_err());
        #[cfg(target_pointer_width = "64")]
        assert!(pack_header(u32::MAX as usize + 1).is_err());
        assert_eq!(pack_header(256).unwrap(), *b"PACK\0\0\0\x02\0\0\x01\0");
        for (kind, len, expected) in [
            (1, 0, &[0x10][..]),
            (2, 15, &[0x2f]),
            (1, 16, &[0x90, 1]),
            (2, 2047, &[0xaf, 0x7f]),
            (1, 2048, &[0x90, 0x80, 1]),
        ] {
            let mut bytes = vec![];
            entry_header(kind, len, &mut bytes);
            assert_eq!(bytes, expected);
        }
    }

    #[test]
    fn only_accept_the_exact_pack_checksum_and_terminator() {
        for width in [20, 32] {
            let trailer = vec![0xab; width];
            let id = hex(&trailer);
            let line = format!("keep\t{id}\n");
            validate_response(line.as_bytes(), &trailer).unwrap();
            for bad in [
                line.trim_end().into(),
                format!("keep\t{}\n", "ab".repeat(52 - width)),
                format!("keep\t{}\n", "cd".repeat(width)),
                format!("pack\t{id}\n"),
                format!("{line}\n"),
                String::new(),
            ] {
                assert!(validate_response(bad.as_bytes(), &trailer).is_err());
            }
        }
    }

    #[test]
    fn oversized_pipes_are_drained_but_retained_output_is_bounded() {
        let mut reader = Some(drain(io::repeat(42).take(1024 * 1024), 71).unwrap());
        assert_eq!(collect(&mut reader).unwrap(), [42; 71]);
    }
}
