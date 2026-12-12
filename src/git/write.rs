//! Raw commit writes through one Git process and one private reusable file.
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{Git, parse_oid_output};
use crate::process::{bounded_line, start_piped};

pub struct CommitWriter {
    mode: WriterMode,
    oid_len: usize,
}

enum WriterMode {
    Persistent(PersistentWriter),
    // Git's line protocol cannot represent unpaired Windows UTF-16 surrogates.
    OneShot(Git),
}

struct PersistentWriter {
    child: Child,
    output: BufReader<ChildStdout>,
    scratch: ScratchFile,
    request: Vec<u8>,
}

impl CommitWriter {
    pub(super) fn start(git: &Git, oid_len: usize) -> Result<Self, String> {
        if !matches!(oid_len, 40 | 64) {
            return Err("unsupported commit object ID length".to_owned());
        }
        let scratch = ScratchFile::create()?;
        let Some(request) = quoted_path(&scratch.path) else {
            return Ok(Self {
                mode: WriterMode::OneShot(git.clone()),
                oid_len,
            });
        };
        let mut command = git.command();
        // Rust can create native scratch paths beyond MAX_PATH even when Git's
        // default path policy cannot open them. Scope this to our writer only.
        #[cfg(windows)]
        command.args(["-c", "core.longpaths=true"]);
        let (child, output) = start_piped(
            command
                .args([
                    "hash-object",
                    "-t",
                    "commit",
                    "-w",
                    "--stdin-paths",
                    "--no-filters",
                ])
                // A caller's GIT_FLUSH=0 would deadlock the request/reply loop.
                .env("GIT_FLUSH", "1"),
            "commit writer",
        )?;
        Ok(Self {
            mode: WriterMode::Persistent(PersistentWriter {
                child,
                output,
                scratch,
                request,
            }),
            oid_len,
        })
    }

    pub fn write_commit(&mut self, content: &[u8]) -> Result<String, String> {
        let oid = match &mut self.mode {
            WriterMode::OneShot(git) => git.write_commit_object(content)?,
            WriterMode::Persistent(writer) => {
                let file = writer
                    .scratch
                    .file
                    .as_mut()
                    .ok_or("commit scratch file is closed")?;
                file.seek(SeekFrom::Start(0))
                    .and_then(|_| file.set_len(0))
                    .and_then(|()| file.write_all(content))
                    .map_err(|error| format!("could not prepare raw commit for Git: {error}"))?;
                writer
                    .child
                    .stdin
                    .as_mut()
                    .ok_or("commit writer input is closed")?
                    .write_all(&writer.request)
                    .map_err(|error| format!("could not send commit path to Git: {error}"))?;
                read_oid(&mut writer.output, self.oid_len)?
            }
        };
        if oid.len() != self.oid_len {
            return Err("commit writer returned an object ID for the wrong hash format".to_owned());
        }
        Ok(oid)
    }

    // Check process completion before safety checks and ref publication.
    pub fn finish(mut self) -> Result<(), String> {
        if let WriterMode::Persistent(writer) = &mut self.mode {
            writer.child.stdin.take();
            let remaining = std::io::copy(&mut writer.output, &mut std::io::sink())
                .map_err(|error| format!("could not finish reading commit writer: {error}"))?;
            let status = writer
                .child
                .wait()
                .map_err(|error| format!("could not wait for commit writer: {error}"))?;
            if !status.success() {
                return Err(format!("commit writer failed with {status}"));
            }
            if remaining != 0 {
                return Err("commit writer returned unexpected trailing output".to_owned());
            }
        }
        Ok(())
    }
}

impl Drop for PersistentWriter {
    fn drop(&mut self) {
        self.child.stdin.take();
        // A protocol error can leave stdout undrained. No refs are involved.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn read_oid(reader: &mut impl BufRead, oid_len: usize) -> Result<String, String> {
    let response = bounded_line(reader, (oid_len + 2) as u64)
        .map_err(|error| format!("could not read commit writer response: {error}"))?;
    let oid = parse_oid_output(response)?;
    if oid.len() != oid_len {
        return Err("commit writer returned an object ID for the wrong hash format".to_owned());
    }
    Ok(oid)
}

fn quoted_path(path: &Path) -> Option<Vec<u8>> {
    #[cfg(windows)]
    {
        // Git for Windows cannot open verbatim paths. Do not strip the prefix:
        // doing so can change trailing-dot/space semantics. Use the stdin fallback.
        if path.components().next().is_some_and(|component| {
            matches!(
                component,
                std::path::Component::Prefix(prefix) if matches!(prefix.kind(),
                    std::path::Prefix::Verbatim(_) | std::path::Prefix::VerbatimDisk(_)
                        | std::path::Prefix::VerbatimUNC(_, _))
            )
        }) {
            return None;
        }
    }
    #[cfg(unix)]
    let bytes = {
        use std::os::unix::ffi::OsStrExt;
        path.as_os_str().as_bytes()
    };
    #[cfg(not(unix))]
    let bytes = path.to_str()?.as_bytes();
    // C-style octal escapes preserve quotes, newlines and native filename bytes.
    let mut quoted = Vec::with_capacity(bytes.len() * 4 + 3);
    quoted.push(b'"');
    for &byte in bytes {
        quoted.extend_from_slice(&[
            b'\\',
            b'0' + (byte >> 6),
            b'0' + ((byte >> 3) & 7),
            b'0' + (byte & 7),
        ]);
    }
    quoted.extend_from_slice(b"\"\n");
    Some(quoted)
}

struct ScratchFile {
    file: Option<File>,
    path: PathBuf,
    directory: PathBuf,
}

impl ScratchFile {
    fn create() -> Result<Self, String> {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| format!("could not name commit scratch directory: {error}"))?
            .as_nanos();
        // Absolute paths remain stable when Git sets up the repository.
        let parent = std::path::absolute(std::env::temp_dir())
            .map_err(|error| format!("could not locate commit scratch directory: {error}"))?;
        for _ in 0..100 {
            let directory = parent.join(format!(
                "git-autopen-write-{}-{timestamp}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            ));
            let builder = fs::DirBuilder::new();
            #[cfg(unix)]
            let builder = {
                use std::os::unix::fs::DirBuilderExt;
                let mut builder = builder;
                builder.mode(0o700);
                builder
            };
            match builder.create(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!(
                        "could not create commit scratch directory: {error}"
                    ));
                }
            }
            let path = directory.join("commit");
            let mut scratch = Self {
                file: None,
                path,
                directory,
            };
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            scratch.file = Some(
                options
                    .open(&scratch.path)
                    .map_err(|error| format!("could not create commit scratch file: {error}"))?,
            );
            return Ok(scratch);
        }
        Err("could not create a unique commit scratch directory".to_owned())
    }
}

impl Drop for ScratchFile {
    fn drop(&mut self) {
        // Remove only our exact file and now-empty directory, never recursively.
        if self.file.take().is_some() {
            let _ = fs::remove_file(&self.path);
        }
        let _ = fs::remove_dir(&self.directory);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn writer_response_checks_width_termination_and_bounded_output() {
        for width in [40, 64] {
            let oid = "a".repeat(width);
            assert_eq!(
                read_oid(&mut Cursor::new(format!("{oid}\n")), width).unwrap(),
                oid
            );
            for bad in [
                oid.clone(),
                format!("{}\n", "b".repeat(104 - width)),
                format!("{}\n", "x".repeat(width)),
                String::new(),
            ] {
                assert!(read_oid(&mut Cursor::new(bad), width).is_err());
            }
            let mut long = Cursor::new(vec![b'x'; 1024 * 1024]);
            assert!(read_oid(&mut long, width).is_err());
            assert_eq!(long.position(), (width + 2) as u64);
        }
    }

    #[test]
    fn quoted_paths_preserve_quotes_newlines_and_unicode() {
        let original = Path::new("space quote\"\nλ");
        let encoded = quoted_path(original).unwrap();
        assert_eq!(encoded[0], b'"');
        assert!(encoded.ends_with(b"\"\n"));
        let decoded: Vec<u8> = encoded[1..encoded.len() - 2]
            .chunks_exact(4)
            .map(|chunk| (chunk[1] - b'0') * 64 + (chunk[2] - b'0') * 8 + chunk[3] - b'0')
            .collect();
        assert_eq!(decoded, original.to_str().unwrap().as_bytes());
    }

    #[test]
    fn scratch_is_exclusive_and_cleans_up_its_own_files() {
        let first = ScratchFile::create().unwrap();
        let second = ScratchFile::create().unwrap();
        assert_ne!(first.directory, second.directory);
        assert!(first.path.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&first.directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&first.path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let directory = first.directory.clone();
        drop(first);
        assert!(!directory.exists());
        assert!(second.path.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn quoted_paths_preserve_non_utf8_bytes() {
        use std::os::unix::ffi::OsStrExt;
        assert_eq!(
            quoted_path(Path::new(std::ffi::OsStr::from_bytes(b"\xff"))).unwrap(),
            b"\"\\377\"\n"
        );
    }

    #[cfg(windows)]
    #[test]
    fn unpaired_windows_surrogates_use_the_stdin_fallback() {
        use std::os::windows::ffi::OsStringExt;
        let path = PathBuf::from(std::ffi::OsString::from_wide(&[0xd800]));
        assert!(quoted_path(&path).is_none());
        for path in [r"\\?\C:\temp\commit", r"\\?\UNC\server\share\commit"] {
            assert!(quoted_path(Path::new(path)).is_none());
        }
    }
}
