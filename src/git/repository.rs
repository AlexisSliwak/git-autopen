//! Desktop requests start in a folder chosen by the main process. Discovery is
//! allowed for the picker, but a later operation must never climb to a parent.
use super::{Git, check_status, path_from_output};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

const CHANGED: &str = "The repository folder changed. Open it again and review a new preview.";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Repository {
    root: PathBuf,
    git_dir: PathBuf,
    bare: bool,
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

impl Repository {
    fn discover(git: &Git) -> Result<Self, String> {
        let root = git.repository_root()?;
        let directory = |option| {
            let output = git.capture(&["rev-parse", "--path-format=absolute", option])?;
            check_status(&output, "Could not locate the Git directory")?;
            path_from_output(output.stdout)
        };
        let git_dir = directory("--absolute-git-dir")?;
        let common_dir = directory("--git-common-dir")?;
        let bare = git.capture_text(&["rev-parse", "--is-bare-repository"])? == "true";
        // A linked worktree has its own HEAD and shares objects and local config.
        // Directory modification times change on normal writes and are not IDs.
        let identity = format!(
            "{bare}:{}:{}:{}",
            directory_id(&root)?,
            directory_id(&git_dir)?,
            directory_id(&common_dir)?,
        );
        Ok(Self {
            root,
            git_dir,
            bare,
            identity,
        })
    }

    pub(super) fn pin(&self, command: &mut Command) {
        command.env("GIT_DIR", &self.git_dir);
        if !self.bare {
            command.env("GIT_WORK_TREE", &self.root);
        }
    }
}

impl Git {
    /// Only an explicit open may resolve a subdirectory to a containing repo.
    pub fn bind_repository(&mut self, expected: Option<&str>) -> Result<(PathBuf, String), String> {
        let repository = Repository::discover(self)?;
        if let Some(expected) = expected {
            if expected != repository.identity
                || env::current_dir()
                    .and_then(fs::canonicalize)
                    .map_err(|_| CHANGED)?
                    != repository.root.canonicalize().map_err(|_| CHANGED)?
            {
                return Err(CHANGED.into());
            }
        }
        let result = (repository.root.clone(), repository.identity.clone());
        self.repository = Some(repository);
        Ok(result)
    }

    pub fn check_repository(&self) -> Result<(), String> {
        if let Some(expected) = &self.repository {
            let unbound = Self {
                program: self.program.clone(),
                repository: None,
            };
            if &Repository::discover(&unbound)? != expected {
                return Err(CHANGED.into());
            }
        }
        Ok(())
    }
}
