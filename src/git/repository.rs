//! Desktop requests start in a folder chosen by the main process. Discovery is
//! allowed for the picker, but a later operation must never climb to a parent.
use super::{Git, check_status, path_from_output};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

const CHANGED: &str = "The repository folder changed. Open it again and review a new preview.";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Repository {
    root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    pub(super) bare: bool,
    identity: String,
}

fn directory_id(path: &Path) -> Result<String, String> {
    let data = fs::metadata(path).map_err(|error| format!("{CHANGED} {error}"))?;
    if !data.is_dir() {
        return Err(CHANGED.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!("{}-{}", data.dev(), data.ino()))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        Ok(data.creation_time().to_string())
    }
}

// The old directories can survive a linked worktree being redirected. Check
// its small Git pointer files too. Unusual encodings or sizes fall back to Git.
fn verify_pointer(file: &Path, prefix: &[u8], expected: &Path) -> Result<(), String> {
    let mut bytes = Vec::new();
    if !file.is_file() {
        return Err(CHANGED.into());
    }
    fs::File::open(file)
        .and_then(|f| f.take(8193).read_to_end(&mut bytes))
        .map_err(|_| CHANGED)?;
    if bytes.len() > 8192 {
        return Err(CHANGED.into());
    }
    let path = bytes.strip_prefix(prefix).ok_or(CHANGED)?;
    let path = path.strip_suffix(b"\n").unwrap_or(path);
    let path = path.strip_suffix(b"\r").unwrap_or(path);
    let target = file
        .parent()
        .ok_or(CHANGED)?
        .join(super::os_string_from_bytes(path.to_vec())?);
    if target.canonicalize().map_err(|_| CHANGED)?
        != expected.canonicalize().map_err(|_| CHANGED)?
    {
        return Err(CHANGED.into());
    }
    Ok(())
}

impl Repository {
    fn discover(git: &Git, cwd: &Path) -> Result<Self, String> {
        let query = |args: &[&str]| {
            git.command()
                .current_dir(cwd)
                .arg("rev-parse")
                .args(args)
                .output()
                .map_err(|error| format!("Could not locate the Git directory: {error}"))
        };
        let output = query(&[
            "--is-bare-repository",
            "--path-format=absolute",
            "--absolute-git-dir",
            "--git-common-dir",
            "--show-toplevel",
        ])?;
        // Split on LF only. A native path can itself contain LF (or end in CR).
        let lines: Vec<_> = output
            .stdout
            .split_inclusive(|b| *b == b'\n')
            .take(5)
            .collect();
        let (root, git_dir, common_dir, bare) = match lines.as_slice() {
            [b"false\n" | b"false\r\n", git, common, root] if output.status.success() => (
                path_from_output(root.to_vec())?,
                path_from_output(git.to_vec())?,
                path_from_output(common.to_vec())?,
                false,
            ),
            _ => {
                let bare = query(&["--is-bare-repository"])?;
                check_status(&bare, "this command must run inside a Git repository")?;
                let bare = super::parse_one_line(bare.stdout, "bare repository state")? == "true";
                let directory = |option| {
                    let output = query(&["--path-format=absolute", option])?;
                    check_status(&output, "Could not locate the Git directory")?;
                    path_from_output(output.stdout)
                };
                let git_dir = directory("--absolute-git-dir")?;
                let root = if bare {
                    git_dir.clone()
                } else {
                    let root = query(&["--show-toplevel"])?;
                    if !root.status.success() {
                        return Err("Choose the repository working tree folder, outside its .git directory.".into());
                    }
                    path_from_output(root.stdout)?
                };
                (root, git_dir, directory("--git-common-dir")?, bare)
            }
        };
        let identity = Self::identity(bare, &root, &git_dir, &common_dir)?;
        Ok(Self {
            root,
            git_dir,
            common_dir,
            bare,
            identity,
        })
    }

    fn identity(bare: bool, root: &Path, git: &Path, common: &Path) -> Result<String, String> {
        Ok(format!(
            "{bare}:{}:{}:{}",
            directory_id(root)?,
            directory_id(git)?,
            directory_id(common)?
        ))
    }

    fn verify_unchanged(&self, cwd: &Path) -> Result<(), String> {
        if self.identity != Self::identity(self.bare, &self.root, &self.git_dir, &self.common_dir)?
            || cwd.canonicalize().map_err(|_| CHANGED)?
                != self.root.canonicalize().map_err(|_| CHANGED)?
        {
            return Err(CHANGED.into());
        }
        let dot_git = self.root.join(".git");
        if !self.bare && dot_git != self.git_dir {
            verify_pointer(&dot_git, b"gitdir: ", &self.git_dir)?;
        }
        let common = self.git_dir.join("commondir");
        if self.git_dir != self.common_dir || common.try_exists().map_err(|_| CHANGED)? {
            verify_pointer(&common, b"", &self.common_dir)?;
        }
        Ok(())
    }

    pub(super) fn pin(&self, command: &mut Command) {
        command
            .current_dir(&self.root)
            .env("GIT_DIR", &self.git_dir);
        if !self.bare {
            command.env("GIT_WORK_TREE", &self.root);
        }
    }
}

impl Git {
    /// Only an explicit open may resolve a subdirectory to a containing repo.
    pub fn bind_repository(&mut self, expected: Option<&str>) -> Result<(PathBuf, String), String> {
        self.bind_at(&env::current_dir().map_err(|_| CHANGED)?, expected)
    }

    pub fn bind_at(
        &mut self,
        cwd: &Path,
        expected: Option<&str>,
    ) -> Result<(PathBuf, String), String> {
        self.repository = None;
        let repository = Repository::discover(self, cwd).map_err(|error| {
            if expected.is_some() {
                CHANGED.to_owned()
            } else {
                error
            }
        })?;
        if let Some(expected) = expected {
            if expected != repository.identity
                || cwd.canonicalize().map_err(|_| CHANGED)?
                    != repository.root.canonicalize().map_err(|_| CHANGED)?
            {
                return Err(CHANGED.into());
            }
        }
        let result = (repository.root.clone(), repository.identity.clone());
        self.repository = Some(repository);
        Ok(result)
    }

    pub fn verify_unchanged(&self, cwd: &Path) -> Result<(), String> {
        self.repository
            .as_ref()
            .ok_or(CHANGED)?
            .verify_unchanged(cwd)
    }

    pub fn check_repository(&self) -> Result<(), String> {
        if let Some(expected) = &self.repository {
            let unbound = Self {
                program: self.program.clone(),
                repository: None,
            };
            if &Repository::discover(&unbound, &expected.root)? != expected {
                return Err(CHANGED.into());
            }
        }
        Ok(())
    }
}
