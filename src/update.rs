//! The main process authorizes one exact pair of packages over a live pipe.
//! Nothing on disk can resume an installation or grant that authorization.
mod native;
#[cfg(test)]
mod tests;

use crate::crypto::{Sha256, hex};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const LIMIT: u64 = 512 * 1024 * 1024;
const STEP: Duration = Duration::from_millis(150);

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid update request")
}

fn digest(path: &Path) -> io::Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || !(1..=LIMIT).contains(&metadata.len()) {
        return Err(invalid());
    }
    let mut input = File::open(path)?.take(LIMIT + 1);
    let mut sha = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let n = input.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
    }
    if input.limit() != LIMIT + 1 - metadata.len() {
        return Err(invalid());
    }
    Ok(hex(&sha.finalize()))
}

struct Package {
    file: PathBuf,
    version: String,
    hash: String,
}

impl Package {
    fn verify(&self) -> io::Result<()> {
        if digest(&self.file)? != self.hash {
            return Err(invalid());
        }
        Ok(())
    }
}

struct Install {
    executable: PathBuf,
    resources: PathBuf,
    stage: PathBuf,
    token: String,
    parent: u32,
    previous: Package,
    next: Package,
}

fn text(s: std::ffi::OsString) -> io::Result<String> {
    s.into_string().map_err(|_| invalid())
}

impl Install {
    fn request() -> io::Result<Self> {
        let mut args = std::env::args_os().skip(1);
        let parent = text(args.next().ok_or_else(invalid)?)?
            .parse::<u32>()
            .map_err(|_| invalid())?;
        let executable = PathBuf::from(args.next().ok_or_else(invalid)?);
        let kind = text(args.next().ok_or_else(invalid)?)?;
        if parent == 0 || !executable.is_absolute() || !native::supported(&kind, &executable) {
            return Err(invalid());
        }
        let helper = std::env::current_exe()?;
        let stage = helper.parent().ok_or_else(invalid)?.to_owned();
        let token = stage
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix(".update-"))
            .filter(|id| id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()))
            .ok_or_else(invalid)?
            .to_owned();
        let mut package = |name: &str| -> io::Result<Package> {
            let version = text(args.next().ok_or_else(invalid)?)?;
            let hash = text(args.next().ok_or_else(invalid)?)?;
            if version.is_empty()
                || version.len() > 96
                || !version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
                || hash.len() != 64
                || !hash.bytes().all(|c| c.is_ascii_hexdigit())
            {
                return Err(invalid());
            }
            Ok(Package {
                file: stage.join(format!("{name}.{kind}")),
                version,
                hash,
            })
        };
        let previous = package("previous")?;
        let next = package("next")?;
        if args.next().is_some() || previous.version == next.version {
            return Err(invalid());
        }
        let directory = executable.parent().ok_or_else(invalid)?;
        #[cfg(target_os = "macos")]
        let resources = directory.parent().ok_or_else(invalid)?.join("Resources");
        #[cfg(not(target_os = "macos"))]
        let resources = directory.join("resources");
        Ok(Self {
            executable,
            resources,
            stage,
            token,
            parent,
            previous,
            next,
        })
    }

    fn installed(&self, package: &Package) -> bool {
        let check = || -> io::Result<bool> {
            let manifest = self.resources.join("update-version");
            let stamp = fs::symlink_metadata(&manifest)?;
            if !stamp.is_file()
                || stamp.len() > 256
                || !fs::symlink_metadata(&self.executable)?.is_file()
            {
                return Ok(false);
            }
            let recorded = fs::read_to_string(manifest)?;
            let hash = digest(&self.resources.join("app.asar"))?;
            for name in ["autopen-engine", "autopen-update"] {
                let tool = self
                    .resources
                    .join("engine")
                    .join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
                let info = fs::symlink_metadata(tool)?;
                if !info.is_file() || info.len() == 0 {
                    return Ok(false);
                }
            }
            Ok(recorded == format!("{}\n{hash}\n", package.version))
        };
        check().unwrap_or(false)
    }

    // Keep the replacement hidden until both the main process and the
    // sandboxed renderer have completed startup at the original location.
    fn launch(&self, package: &Package, phase: &str) -> bool {
        if !self.installed(package) {
            return false;
        }
        let mut command = Command::new(&self.executable);
        command
            .env("GIT_AUTOPEN_UPDATE", &self.token)
            .env("GIT_AUTOPEN_PHASE", phase)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(dir) = self.executable.parent() {
            command.current_dir(dir);
        }
        let Ok(mut child) = command.spawn() else {
            return false;
        };
        let ready = self.stage.join(format!("{phase}.ready"));
        let accepted = self.stage.join(format!("{phase}.accepted"));
        let limit = Instant::now() + Duration::from_secs(90);
        while Instant::now() < limit {
            if !matches!(child.try_wait(), Ok(None)) {
                return false;
            }
            if fs::read_to_string(&ready).is_ok_and(|s| s == package.version) {
                if OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&accepted)
                    .is_ok()
                {
                    return true;
                }
                break;
            }
            thread::sleep(STEP);
        }
        // This is the hidden child we launched. It has never accepted input.
        let _ = child.kill();
        let _ = child.wait();
        false
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Build {
    Original,
    Offered,
}

trait Replacement {
    fn active(&self, build: Build) -> bool;
    fn install(&self, build: Build) -> bool;
    fn start(&self, build: Build) -> bool;
}

impl Install {
    fn package(&self, build: Build) -> &Package {
        match build {
            Build::Original => &self.previous,
            Build::Offered => &self.next,
        }
    }
}

impl Replacement for Install {
    fn active(&self, build: Build) -> bool {
        self.installed(self.package(build))
    }

    fn install(&self, build: Build) -> bool {
        let package = self.package(build);
        package.verify().is_ok() && native::replace(&self.executable, package).is_ok()
    }

    fn start(&self, build: Build) -> bool {
        let phase = match build {
            Build::Offered => "updated",
            Build::Original => "restored",
        };
        self.launch(self.package(build), phase)
    }
}

// The package manager may have finished even if its exit status was lost.
// Inspect the files before attempting any other write.
fn replace(app: &impl Replacement) -> bool {
    use Build::{Offered, Original};
    if !app.active(Original) {
        return false;
    }
    let reported = app.install(Offered);
    if app.active(Offered) && app.start(Offered) {
        return true;
    }
    if !reported && app.active(Original) && app.start(Original) {
        return true;
    }
    app.install(Original);
    app.active(Original) && app.start(Original)
}

/// Run the packaged, single-use update helper.
pub fn run() -> io::Result<()> {
    let app = Install::request()?;
    if !app.installed(&app.previous) {
        return Err(invalid());
    }
    app.previous.verify()?;
    app.next.verify()?;
    writeln!(io::stdout(), "ready")?;
    io::stdout().flush()?;
    let mut message = String::new();
    io::stdin().lock().take(48).read_line(&mut message)?;
    if message != format!("apply {}\n", app.token) {
        return Err(invalid());
    }
    writeln!(io::stdout(), "accepted")?;
    io::stdout().flush()?;
    if !native::wait_for_exit(app.parent, &app.executable) {
        native::recovery_notice(&app.stage);
        return Err(invalid());
    }
    if app.previous.verify().is_ok() && app.next.verify().is_ok() {
        if replace(&app) {
            return Ok(());
        }
    } else if app.start(Build::Original) {
        return Ok(());
    }
    native::recovery_notice(&app.stage);
    Err(invalid())
}
