//! A short-lived ssh-agent for signing a batch with one key pair. OpenSSH alone
//! reads the private key. Nothing here is offered to other processes.
use crate::process::{background_command, probe_output};
use std::fs;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const STARTUP: Duration = Duration::from_secs(3);
// Leaves time to answer one graphical passphrase prompt. After that,
// ssh-keygen prompts as usual.
const UNLOCK_SECONDS: u64 = 60;
// Forget the key even if this process is killed before it can stop the agent.
const LIFETIME_SECONDS: &str = "3600";

pub(super) struct PrivateAgent {
    child: Option<Child>,
    directory: PathBuf,
}

impl PrivateAgent {
    pub fn start(ssh_add: &Path, key: &Path) -> Option<Self> {
        let program = ssh_add.with_file_name("ssh-agent");
        if !program.is_file() {
            return None;
        }
        let mut agent = Self {
            child: None,
            directory: create_directory()?,
        };
        let socket = agent.socket();
        // Stay in the foreground so that this process owns and reaps the agent.
        let child = background_command(program)
            .arg("-D")
            .arg("-a")
            .arg(&socket)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let child = agent.child.insert(child);
        let deadline = Instant::now() + STARTUP;
        while UnixStream::connect(&socket).is_err() {
            if child.try_wait().ok()?.is_some() || Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(2));
        }

        let mut command = background_command(ssh_add);
        command
            .args(["-q", "-t", LIFETIME_SECONDS, "--"])
            .arg(key)
            .env("SSH_AUTH_SOCK", &socket);
        if std::env::var_os("SSH_ASKPASS_REQUIRE").is_none() {
            command.env("SSH_ASKPASS_REQUIRE", "force");
        }
        // A wrong passphrase makes ssh-add ask again without a limit.
        let loaded = probe_output(&mut command, "SSH key loading", UNLOCK_SECONDS).ok()?;
        loaded.status.success().then_some(agent)
    }

    // Socket paths have a limit of about 100 bytes on Unix.
    pub fn socket(&self) -> PathBuf {
        self.directory.join("s")
    }
}

impl Drop for PrivateAgent {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = fs::remove_file(self.socket());
        let _ = fs::remove_dir(&self.directory);
    }
}

fn create_directory() -> Option<PathBuf> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let directory = std::env::temp_dir().join(format!(
        "autopen-{:x}-{now:x}-{:x}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    if !directory.is_absolute() {
        return None;
    }
    // Creation fails when the name exists, so nobody else can own it.
    fs::DirBuilder::new().mode(0o700).create(&directory).ok()?;
    Some(directory)
}
