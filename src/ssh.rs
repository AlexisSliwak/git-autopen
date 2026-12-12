//! OpenSSH owns signing and private-key access. Discovery reads only public
//! listings, ordinary .pub files and Git's existing signing-key preference.
use std::collections::BTreeMap;
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::git::Git;
use crate::process::{
    PublicFile, background_command, capture_with_input, check_status, probe_output,
};

const MAX_PUBLIC: usize = 16 * 1024;
const MAX_KEYS: usize = 256;
const PRINCIPAL: &str = "git-autopen";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SshKey {
    pub(crate) public: String,
    /// The *public* counterpart of a local key. None means agent-only.
    pub(crate) file: Option<PathBuf>,
}

pub(crate) struct Candidate {
    pub key: SshKey,
    pub fingerprint: String,
    pub label: String,
    pub available: bool,
    pub preferred: bool,
}

pub(crate) fn valid_fingerprint(value: &[u8]) -> bool {
    value.strip_prefix(b"SHA256:").is_some_and(|hash| {
        hash.len() == 43
            && hash
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
    })
}

fn home() -> Option<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
}

fn client_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(windows)]
    let native = [
        env::var_os("ProgramFiles").map(|dir| PathBuf::from(dir).join("OpenSSH")),
        env::var_os("SystemRoot").map(|dir| PathBuf::from(dir).join("System32/OpenSSH")),
    ];
    // Without a Unix socket, Windows agents normally expose the native
    // OpenSSH named pipe. Keep the agent listing and signing clients together.
    #[cfg(windows)]
    if env::var_os("SSH_AUTH_SOCK").is_none() {
        dirs.extend(native.iter().flatten().cloned());
    }
    dirs.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
    #[cfg(windows)]
    {
        dirs.extend(native.into_iter().flatten());
        for folder in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(root) = env::var_os(folder) {
                dirs.push(PathBuf::from(root).join("Git/usr/bin"));
            }
        }
    }
    #[cfg(unix)]
    dirs.push(PathBuf::from("/usr/bin"));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| dir.is_absolute() && seen.insert(dir.clone()));
    dirs
}

fn supports_signatures(usage: &[u8]) -> bool {
    let text = String::from_utf8_lossy(usage);
    ["-Y sign ", "-Y verify ", "-Y find-principals "]
        .iter()
        .all(|mode| text.contains(mode))
}

fn find_keygen() -> Result<PathBuf, String> {
    let mut first = None;
    for dir in client_dirs() {
        let candidate = dir.join(format!("ssh-keygen{}", env::consts::EXE_SUFFIX));
        if !candidate.is_file() {
            continue;
        }
        // The usage synopsis is available without a terminal, a private
        // key or an agent. Older clients can list keys but cannot sign.
        if let Ok(output) = probe_output(
            background_command(&candidate).arg("-?"),
            "OpenSSH client check",
            2,
        ) {
            if supports_signatures(&output.stderr) || supports_signatures(&output.stdout) {
                return Ok(candidate);
            }
        }
        first.get_or_insert(candidate);
    }
    match first {
        Some(path) => Err(format!(
            "{} did not advertise Git signing and verification support. Install a recent OpenSSH client with ssh-keygen -Y support, then reopen Git Autopen.",
            path.display()
        )),
        None => {
            Err("Install a recent OpenSSH client with ssh-keygen and reopen Git Autopen.".into())
        }
    }
}

pub(crate) fn keygen() -> Result<&'static Path, String> {
    // One engine process serves one operation. Never probe per key or commit.
    static PROGRAM: std::sync::OnceLock<Result<PathBuf, String>> = std::sync::OnceLock::new();
    PROGRAM
        .get_or_init(find_keygen)
        .as_deref()
        .map_err(Clone::clone)
}

fn agent_client() -> Result<PathBuf, String> {
    let program = keygen()?;
    let name = format!("ssh-add{}", env::consts::EXE_SUFFIX);
    let sibling = program.with_file_name(&name);
    if sibling.is_file() {
        return Ok(sibling);
    }
    #[cfg(unix)]
    if let Some(path) = client_dirs()
        .into_iter()
        .map(|dir| dir.join(&name))
        .find(|file| file.is_file())
    {
        return Ok(path);
    }
    Err(format!(
        "Install ssh-add alongside {} to use keys from an agent.",
        program.display()
    ))
}

fn agent_env(command: &mut Command) {
    #[cfg(unix)]
    if env::var_os("SSH_AUTH_SOCK").is_none() {
        use std::os::unix::fs::FileTypeExt;
        // GUI launches may lack the socket exported by an interactive shell.
        let Some(home) = home() else { return };
        for suffix in [
            ".1password/agent.sock",
            "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock",
            ".bitwarden-ssh-agent.sock",
            "Library/Containers/com.bitwarden.desktop/Data/.bitwarden-ssh-agent.sock",
            "snap/bitwarden/current/.bitwarden-ssh-agent.sock",
            ".var/app/com.bitwarden.desktop/data/.bitwarden-ssh-agent.sock",
        ] {
            let path = home.join(suffix);
            if path
                .metadata()
                .is_ok_and(|meta| meta.file_type().is_socket())
            {
                command.env("SSH_AUTH_SOCK", path);
                return;
            }
        }
    }
    #[cfg(not(unix))]
    let _ = command;
}

fn agent_listing() -> Result<Vec<(String, String)>, String> {
    if env::var_os("SSH_AUTH_SOCK").is_some_and(|value| value.is_empty()) {
        return Err("The SSH agent is disabled for this session.".into());
    }
    let mut command = background_command(agent_client()?);
    agent_env(&mut command);
    let output = probe_output(command.arg("-L"), "SSH agent key listing", 3)?;
    if !output.status.success() {
        return Err(if output.status.code() == Some(1) {
            "The SSH agent has no identities. Load your signing key, then refresh."
        } else {
            "No SSH agent connection. Start or unlock your agent and make its socket available to the desktop app."
        }.into());
    }
    Ok(output
        .stdout
        .split(|b| *b == b'\n')
        .take(MAX_KEYS)
        .filter_map(parse_public)
        .collect())
}

fn parse_public(bytes: &[u8]) -> Option<(String, String)> {
    if bytes.len() > MAX_PUBLIC {
        return None;
    }
    let bytes = bytes.trim_ascii();
    if bytes.iter().any(|byte| matches!(byte, b'\n' | b'\r' | 0)) {
        return None;
    }
    let text = String::from_utf8_lossy(bytes);
    let mut words = text.split_ascii_whitespace();
    let kind = words.next()?;
    let data = words.next()?;
    if !(matches!(
        kind,
        "ssh-ed25519"
            | "ssh-rsa"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
            | "sk-ssh-ed25519@openssh.com"
            | "sk-ecdsa-sha2-nistp256@openssh.com"
    ) || kind.starts_with("ssh-mldsa")
        && kind.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        || !data
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
    {
        return None;
    }
    let comment: String = words
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(160)
        .collect();
    Some((format!("{kind} {data}"), comment))
}

fn read_public(file: &Path) -> Option<(String, String)> {
    if !file.is_absolute() || file.extension()? != "pub" {
        return None;
    }
    // Exclude symlinks, pipes, directories and multi-key authorized_keys files.
    let metadata = file.symlink_metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_PUBLIC as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(file)
        .ok()?
        .take(MAX_PUBLIC as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    parse_public(&bytes)
}

fn fingerprint(public: &str) -> Result<String, String> {
    let output = capture_with_input(
        background_command(keygen()?).args(["-l", "-E", "sha256", "-f", "-"]),
        format!("{public}\n").as_bytes(),
        "OpenSSH fingerprint check",
    )?;
    check_status(&output, "OpenSSH could not read this public key")?;
    let result = String::from_utf8_lossy(&output.stdout);
    result
        .split_ascii_whitespace()
        .nth(1)
        .filter(|value| valid_fingerprint(value.as_bytes()))
        .map(str::to_owned)
        .ok_or_else(|| "OpenSSH did not return a SHA256 fingerprint.".into())
}

fn public_path(value: &OsStr) -> Option<PathBuf> {
    let path = Path::new(value);
    let path = if let Ok(suffix) = path.strip_prefix("~") {
        home()?.join(suffix)
    } else {
        path.to_path_buf()
    };
    if !path.is_absolute() {
        return None;
    }
    if path.extension() == Some(OsStr::new("pub")) {
        return Some(path);
    }
    let mut path = path.into_os_string();
    path.push(".pub");
    Some(path.into())
}

pub(crate) fn discover(
    git: &Git,
    preference: &str,
    picked: Option<&Path>,
) -> Result<(Vec<Candidate>, String), String> {
    keygen()?;
    let mut results: Vec<Candidate> = Vec::new();
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let mut warning = String::new();
    let preferred =
        parse_public(preference.trim_start_matches("key::").as_bytes()).map(|pair| pair.0);
    let preferred_file = public_path(OsStr::new(preference));
    let mut add = |public: String, comment: String, file: Option<&Path>| {
        let available = file.is_none_or(|path| {
            path.with_extension("")
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_file())
        });
        let preferred = preferred.as_ref() == Some(&public)
            || file.is_some() && file == preferred_file.as_deref();
        if let Some(index) = seen.get(&public) {
            let candidate = &mut results[*index];
            candidate.preferred |= preferred;
            if !candidate.available && available {
                candidate.available = true;
                candidate.key.file = file.map(Path::to_path_buf);
                if !comment.is_empty() {
                    candidate.label = comment;
                }
            }
            return;
        }
        if results.len() >= MAX_KEYS {
            return;
        }
        let Ok(fingerprint) = fingerprint(&public) else {
            return;
        };
        let label = if comment.is_empty() {
            file.and_then(Path::file_name)
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "SSH agent".into())
        } else {
            comment
        };
        seen.insert(public.clone(), results.len());
        results.push(Candidate {
            fingerprint,
            label,
            preferred,
            available,
            key: SshKey {
                public,
                file: file.map(Path::to_path_buf),
            },
        });
    };
    if let Some(path) = picked {
        let (public, comment) = read_public(path)
            .ok_or("Choose a single OpenSSH public key in a regular .pub file.")?;
        add(public, comment, Some(path));
    } else {
        match agent_listing() {
            Ok(listing) => {
                for (public, comment) in listing {
                    add(public, comment, None);
                }
            }
            Err(error) => warning = error,
        }
        // Only user-level configuration can extend the directory scan.
        let configured = git
            .global_config_value("user.signingkey")?
            .and_then(|value| public_path(&value));
        let mut files = Vec::new();
        if let Some(dir) = home().map(|home| home.join(".ssh")) {
            if let Ok(entries) = fs::read_dir(dir) {
                files.extend(
                    entries
                        .flatten()
                        .map(|entry| entry.path())
                        .filter(|path| path.extension() == Some(OsStr::new("pub")))
                        .take(MAX_KEYS),
                );
            }
        }
        files.sort();
        for path in configured.into_iter().chain(files) {
            if let Some((public, comment)) = read_public(&path) {
                add(public, comment, Some(&path));
            }
        }
    }
    if let Some(path) = preferred_file {
        // An agent key may also have a matching .pub on disk. Only consult
        // permitted paths when correlating the Git hint.
        let permitted = home().is_some_and(|home| path.parent() == Some(&home.join(".ssh")));
        if let Some((public, _)) = permitted.then(|| read_public(&path)).flatten() {
            for candidate in &mut results {
                candidate.preferred |= candidate.key.public == public;
            }
        }
    }
    Ok((results, warning))
}

impl SshKey {
    /// Match the selected key itself, never a filename or an agent comment.
    pub(crate) fn in_agent(&self) -> bool {
        agent_listing().is_ok_and(|keys| keys.iter().any(|(public, _)| *public == self.public))
    }

    pub(crate) fn new(public: String, file: Option<PathBuf>) -> Result<Self, String> {
        if parse_public(public.as_bytes()).is_none_or(|pair| pair.0 != public)
            || file.as_ref().is_some_and(|path| {
                !path.is_absolute() || path.extension() != Some(OsStr::new("pub"))
            })
        {
            return Err("Invalid SSH signing profile. Choose the key again.".into());
        }
        Ok(Self { public, file })
    }

    pub fn mode(&self) -> &'static str {
        if self.file.is_some() { "file" } else { "agent" }
    }

    pub fn label(&self) -> String {
        match &self.file {
            Some(path) => format!("OpenSSH · {}", path.display()),
            None => "OpenSSH · SSH agent".into(),
        }
    }

    pub fn algorithm(&self) -> &str {
        self.public
            .split_ascii_whitespace()
            .next()
            .unwrap_or_default()
    }

    pub(crate) fn validate(&self, expected: &str) -> Result<(), String> {
        if fingerprint(&self.public)? != expected {
            return Err("The SSH public key does not match the saved fingerprint. Reselect your signing key.".into());
        }
        Ok(())
    }

    pub(crate) fn allowed_signers(&self) -> Result<PublicFile, String> {
        PublicFile::create(format!("{PRINCIPAL} namespaces=\"git\" {}\n", self.public).as_bytes())
    }

    pub(crate) fn sign(&self, payload: &[u8]) -> Result<Vec<u8>, String> {
        let mut command = background_command(keygen()?);
        command.args(["-Y", "sign", "-n", "git", "-f"]);
        let temporary;
        if let Some(path) = &self.file {
            if read_public(path).is_none_or(|pair| pair.0 != self.public) {
                return Err("The selected SSH public key changed or disappeared. Check the .pub file and select it again.".into());
            }
            let companion = path.with_extension("");
            if !companion
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_file())
            {
                return Err("Only the public key is available. Load its private key into an SSH agent or restore the key pair.".into());
            }
            command.arg(companion);
        } else {
            temporary = PublicFile::create(format!("{}\n", self.public).as_bytes())?;
            command.arg(&temporary.0);
            agent_env(&mut command);
        }
        // Never ask for a passphrase over the payload stream or a hidden TTY.
        if env::var_os("SSH_ASKPASS_REQUIRE").is_none() {
            command.env("SSH_ASKPASS_REQUIRE", "force");
        }
        let result = capture_with_input(&mut command, payload, "SSH signing")?;
        check_status(
            &result,
            "OpenSSH could not sign. Unlock your agent, approve any hardware prompt or load the key with ssh-add, then retry",
        )?;
        let signature = result.stdout;
        if !signature.starts_with(b"-----BEGIN SSH SIGNATURE-----")
            || !signature
                .trim_ascii_end()
                .ends_with(b"-----END SSH SIGNATURE-----")
        {
            return Err("OpenSSH returned a malformed SSH signature.".into());
        }
        Ok(signature)
    }

    pub(crate) fn verify_proof(&self, data: &[u8], signature: &[u8]) -> Result<(), String> {
        let allowed = self.allowed_signers()?;
        let signature = PublicFile::create(signature)?;
        let output = capture_with_input(
            background_command(keygen()?)
                .args(["-Y", "verify", "-f"])
                .arg(&allowed.0)
                .args(["-I", PRINCIPAL, "-n", "git", "-s"])
                .arg(&signature.0),
            data,
            "OpenSSH verification",
        )?;
        check_status(
            &output,
            "The SSH test signature did not verify against the selected public key",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_client_must_support_both_signing_and_gits_principal_lookup() {
        let full = b"ssh-keygen -Y sign -f file\r\nssh-keygen -Y find-principals -s signature\r\nssh-keygen -Y verify -f signers\r\n";
        assert!(supports_signatures(full));
        for missing in ["-Y sign ", "-Y find-principals ", "-Y verify "] {
            let old = String::from_utf8_lossy(full).replace(missing, "");
            assert!(!supports_signatures(old.as_bytes()));
        }
        assert!(!supports_signatures(b"usage: ssh-keygen [-l] [-E hash]"));
    }

    #[test]
    fn public_lines_exclude_unsafe_files_options_and_multi_key_input() {
        for invalid in [
            "ssh-dss AAA",
            "-----BEGIN OPENSSH PRIVATE KEY-----",
            "ssh-ed25519 AAA\nssh-ed25519 BBB",
            "ssh-rsa AAA\0BBB",
            "from=\"example\" ssh-rsa AAA",
            "ssh-rsa @bad",
            "ssh-ed25519-cert-v01@openssh.com AAA",
        ] {
            assert!(parse_public(invalid.as_bytes()).is_none(), "{invalid:?}");
        }
        assert!(parse_public(&vec![b'A'; MAX_PUBLIC + 1]).is_none());
        for kind in [
            "ssh-rsa",
            "ssh-ed25519",
            "ecdsa-sha2-nistp256",
            "sk-ssh-ed25519@openssh.com",
            "sk-ecdsa-sha2-nistp256@openssh.com",
        ] {
            let line = format!(" {kind}\tAQIDBA==   key   name\r\n");
            let (public, comment) = parse_public(line.as_bytes()).unwrap();
            assert_eq!(public, format!("{kind} AQIDBA=="));
            assert_eq!(comment, "key name");
        }
    }
}
