//! OpenSSH owns signing and private-key access. Discovery reads only public
//! listings, ordinary .pub files and Git's existing signing-key preference.
use std::collections::BTreeMap;
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::crypto::{
    Curve, PreparedEcdsaKey, PreparedEd25519Key, PreparedRsaKey, RsaHash, base64_decode,
    base64_encode, sha256, sha384, sha512,
};
use crate::git::Git;
use crate::process::{
    PublicFile, background_command, capture_with_input, check_status, probe_output,
};

mod agent;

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
    // Reuse a successful probe, but let a later request retry a transient failure.
    static PROGRAM: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    if let Some(program) = PROGRAM.get() {
        return Ok(program);
    }
    let program = find_keygen()?;
    Ok(PROGRAM.get_or_init(|| program))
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

#[cfg(unix)]
fn agent_socket() -> Option<PathBuf> {
    env::var_os("SSH_AUTH_SOCK").map(PathBuf::from).or_else(|| {
        use std::os::unix::fs::FileTypeExt;
        // GUI launches may lack the socket exported by an interactive shell.
        let home = home()?;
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
                return Some(path);
            }
        }
        None
    })
}

fn agent_env(command: &mut Command) {
    #[cfg(unix)]
    if let Some(path) = agent_socket() {
        command.env("SSH_AUTH_SOCK", path);
    }
    #[cfg(not(unix))]
    let _ = command;
}

fn require_agent_enabled() -> Result<(), String> {
    if env::var_os("SSH_AUTH_SOCK").is_some_and(|value| value.is_empty()) {
        return Err("The SSH agent is disabled for this session.".into());
    }
    Ok(())
}

fn agent_listing() -> Result<Vec<(String, String)>, String> {
    require_agent_enabled()?;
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

// SSH wire strings have a big-endian u32 length. Require an exact
// algorithm-specific frame before trusting the fingerprint of the blob.
fn wire_string<'a>(data: &mut &'a [u8]) -> Option<&'a [u8]> {
    let (size, body) = data.split_at_checked(4)?;
    let len = u32::from_be_bytes(size.try_into().ok()?) as usize;
    let (value, rest) = body.split_at_checked(len)?;
    *data = rest;
    Some(value)
}

fn valid_blob(kind: &str, mut data: &[u8]) -> Option<()> {
    if wire_string(&mut data)? != kind.as_bytes() {
        return None;
    }
    match kind {
        "ssh-ed25519" | "sk-ssh-ed25519@openssh.com" => {
            if wire_string(&mut data)?.len() != 32 {
                return None;
            }
        }
        "ssh-rsa" => {
            for _ in 0..2 {
                let n = wire_string(&mut data)?;
                // Positive, minimally encoded SSH mpints, exponent then modulus.
                if *n.first()? >= 128 || (n[0] == 0 && *n.get(1)? < 128) {
                    return None;
                }
            }
        }
        "ecdsa-sha2-nistp256"
        | "ecdsa-sha2-nistp384"
        | "ecdsa-sha2-nistp521"
        | "sk-ecdsa-sha2-nistp256@openssh.com" => {
            let curve = wire_string(&mut data)?;
            let width = match (kind, curve) {
                ("ecdsa-sha2-nistp256" | "sk-ecdsa-sha2-nistp256@openssh.com", b"nistp256") => 32,
                ("ecdsa-sha2-nistp384", b"nistp384") => 48,
                ("ecdsa-sha2-nistp521", b"nistp521") => 66,
                _ => return None,
            };
            let point = wire_string(&mut data)?;
            if point.first() != Some(&4) || point.len() != 1 + 2 * width {
                return None;
            }
        }
        _ if kind.starts_with("ssh-mldsa") && !data.is_empty() => {
            while !data.is_empty() {
                if wire_string(&mut data)?.is_empty() {
                    return None;
                }
            }
        }
        _ => return None,
    }
    if kind.starts_with("sk-") {
        let application = wire_string(&mut data)?;
        if application.is_empty() || application.contains(&0) {
            return None;
        }
    }
    data.is_empty().then_some(())
}

fn public_blob(public: &str) -> Result<Vec<u8>, String> {
    let invalid = "OpenSSH could not read this public key";
    let (kind, data) = public.split_once(' ').ok_or(invalid)?;
    let blob = base64_decode(data).map_err(|_| invalid)?;
    valid_blob(kind, &blob).ok_or(invalid)?;
    Ok(blob)
}

fn fingerprint(public: &str) -> Result<String, String> {
    Ok(blob_fingerprint(&public_blob(public)?))
}

fn blob_fingerprint(blob: &[u8]) -> String {
    format!("SHA256:{}", base64_encode(&sha256(blob), false))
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

    pub(crate) fn verify_proof(&self, data: &[u8], signature: &[u8]) -> Result<(), String> {
        let allowed = self.allowed_signers()?;
        let output = verify_external(&allowed, data, signature, None)?;
        check_status(
            &output,
            "The SSH test signature did not verify against the selected public key",
        )
    }
}

pub(crate) fn verify_external(
    allowed: &PublicFile,
    data: &[u8],
    signature: &[u8],
    revocations: Option<&Path>,
) -> Result<std::process::Output, String> {
    let signature = PublicFile::create(signature)?;
    let mut command = background_command(keygen()?);
    command
        .args(["-Y", "verify", "-f"])
        .arg(&allowed.0)
        .args(["-I", PRINCIPAL, "-n", "git", "-s"])
        .arg(&signature.0);
    if let Some(path) = revocations {
        command.arg("-r").arg(path);
    }
    capture_with_input(&mut command, data, "OpenSSH verification")
}

#[derive(Debug)]
enum SshKeyMaterial {
    /// `None` is a noncanonical or small-order point. No signature can match.
    Ed25519(Option<PreparedEd25519Key>),
    Rsa(PreparedRsaKey),
    Ecdsa(PreparedEcdsaKey),
}

impl SshKeyMaterial {
    // Return None for hardware keys, unfamiliar algorithms and key sizes that
    // only OpenSSH should judge.
    fn parse(mut blob: &[u8]) -> Option<Self> {
        let kind = wire_string(&mut blob)?;
        match kind {
            b"ssh-ed25519" => {
                let point = wire_string(&mut blob)?.try_into().ok()?;
                Some(Self::Ed25519(PreparedEd25519Key::new(point)))
            }
            b"ssh-rsa" => {
                let exponent = wire_string(&mut blob)?;
                let modulus = wire_string(&mut blob)?;
                PreparedRsaKey::new(modulus, exponent).map(Self::Rsa)
            }
            _ => {
                let curve = match kind {
                    b"ecdsa-sha2-nistp256" => Curve::P256,
                    b"ecdsa-sha2-nistp384" => Curve::P384,
                    b"ecdsa-sha2-nistp521" => Curve::P521,
                    _ => return None,
                };
                let _name = wire_string(&mut blob)?;
                PreparedEcdsaKey::new(curve, wire_string(&mut blob)?).map(Self::Ecdsa)
            }
        }
    }

    fn verify(&self, message: &[u8], kind: &[u8], signature: &[u8]) -> Option<bool> {
        match self {
            Self::Ed25519(key) => Some(
                kind == b"ssh-ed25519"
                    && signature.try_into().is_ok_and(|signature| {
                        key.as_ref()
                            .is_some_and(|key| key.verify(message, signature))
                    }),
            ),
            // Leave SHA-1 signatures and other names to OpenSSH's own policy.
            Self::Rsa(key) => match kind {
                b"rsa-sha2-256" => {
                    Some(key.verify_pkcs1v15(RsaHash::Sha256, &sha256(message), signature))
                }
                b"rsa-sha2-512" => {
                    Some(key.verify_pkcs1v15(RsaHash::Sha512, &sha512(message), signature))
                }
                _ => None,
            },
            Self::Ecdsa(key) => {
                let (expected, digest) = match key.curve() {
                    Curve::P256 => (&b"ecdsa-sha2-nistp256"[..], sha256(message).to_vec()),
                    Curve::P384 => (&b"ecdsa-sha2-nistp384"[..], sha384(message).to_vec()),
                    Curve::P521 => (&b"ecdsa-sha2-nistp521"[..], sha512(message).to_vec()),
                };
                let mut rest = signature;
                let (Some(r), Some(s), true) = (
                    wire_string(&mut rest),
                    wire_string(&mut rest),
                    rest.is_empty() && kind == expected,
                ) else {
                    return Some(false);
                };
                for value in [r, s] {
                    match value {
                        // Zero and negative values are never valid.
                        [] => return Some(false),
                        [first, ..] if *first >= 128 => return Some(false),
                        // OpenSSH tolerates extra zero bytes. Let it decide.
                        [0] => return None,
                        [0, next, ..] if *next < 128 => return None,
                        _ => {}
                    }
                }
                let positive = |value| <[u8]>::strip_prefix(value, &[0]).unwrap_or(value);
                Some(key.verify(&digest, positive(r), positive(s)))
            }
        }
    }
}

pub(crate) struct VerificationKey {
    blob: Vec<u8>,
    material: Option<SshKeyMaterial>,
}

impl VerificationKey {
    pub fn new(key: &SshKey, expected: &str) -> Result<Self, String> {
        let blob = public_blob(&key.public)?;
        if blob_fingerprint(&blob) != expected {
            return Err("The SSH public key does not match the saved fingerprint.".into());
        }
        let material = SshKeyMaterial::parse(&blob);
        Ok(Self { blob, material })
    }

    /// Check the envelope and signature without consulting a revocation list.
    /// Reject foreign envelopes here even when only OpenSSH can handle the
    /// algorithm. `None` leaves the whole decision to OpenSSH.
    pub fn verify_crypto(&self, armor: &[u8], payload: &[u8]) -> Option<bool> {
        let Some(bytes) = decode_signature(armor) else {
            return Some(false);
        };
        let Some((fields, hash, mut signature)) = self.envelope(&bytes) else {
            return Some(false);
        };
        let material = self.material.as_ref()?;
        let (Some(kind), Some(value), true) = (
            wire_string(&mut signature),
            wire_string(&mut signature),
            signature.is_empty(),
        ) else {
            return Some(false);
        };
        let mut message = b"SSHSIG".to_vec();
        message.extend_from_slice(fields);
        if hash == b"sha256" {
            message.extend(32u32.to_be_bytes());
            message.extend(sha256(payload));
        } else {
            message.extend(64u32.to_be_bytes());
            message.extend(sha512(payload));
        }
        material.verify(&message, kind, value)
    }

    fn envelope<'a>(&self, bytes: &'a [u8]) -> Option<(&'a [u8], &'a [u8], &'a [u8])> {
        let mut rest = bytes.strip_prefix(b"SSHSIG\0\0\0\x01")?;
        if wire_string(&mut rest)? != self.blob {
            return None;
        }
        let start = rest;
        if wire_string(&mut rest)? != b"git" || !wire_string(&mut rest)?.is_empty() {
            return None;
        }
        let hash = wire_string(&mut rest)?;
        if !matches!(hash, b"sha256" | b"sha512") {
            return None;
        }
        // These three validated wire strings are also the exact signed fields.
        let fields = &start[..start.len() - rest.len()];
        let signature = wire_string(&mut rest)?;
        (rest.is_empty() && !signature.is_empty()).then_some((fields, hash, signature))
    }
}

fn decode_signature(armor: &[u8]) -> Option<Vec<u8>> {
    let mut lines = std::str::from_utf8(armor).ok()?.lines();
    if lines.next()? != "-----BEGIN SSH SIGNATURE-----"
        || lines.next_back()? != "-----END SSH SIGNATURE-----"
    {
        return None;
    }
    let mut data = String::new();
    for line in lines {
        if line.is_empty() {
            return None;
        }
        data.push_str(line);
    }
    if data.len() % 4 != 0 {
        return None;
    }
    base64_decode(&data).ok()
}

pub(crate) enum SshSigningSession<'a> {
    Agent(agent::Agent),
    Fallback(PublicFile),
    File(&'a Path, &'a str),
}

/// Return the private counterpart's path without opening it. The selected
/// public file must still hold the pinned key.
fn companion(path: &Path, public: &str) -> Result<PathBuf, String> {
    if read_public(path).is_none_or(|pair| pair.0 != public) {
        return Err("The selected SSH public key changed or disappeared. Check the .pub file and select it again.".into());
    }
    let companion = path.with_extension("");
    if !companion
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file())
    {
        return Err("Only the public key is available. Load its private key into an SSH agent or restore the key pair.".into());
    }
    Ok(companion)
}

impl<'a> SshSigningSession<'a> {
    pub fn new(key: &'a SshKey, expected_commits: usize) -> Result<Self, String> {
        let blob = public_blob(&key.public)?;
        if let Some(path) = &key.file {
            // Report an unusable pair from sign(), next to the affected commit.
            let agent = companion(path, &key.public).ok().and_then(|private| {
                Self::loaded_agent(&blob, key.algorithm())
                    .or_else(|| Self::private_agent(&private, blob, key, expected_commits))
            });
            return Ok(agent.map_or(Self::File(path, &key.public), Self::Agent));
        }
        require_agent_enabled()?;
        if let Some(agent) = agent::Agent::connect(blob, key.algorithm()) {
            return Ok(Self::Agent(agent));
        }
        Ok(Self::Fallback(PublicFile::create(
            format!("{}\n", key.public).as_bytes(),
        )?))
    }

    // An unlocked copy in the user's agent avoids a process per commit.
    fn loaded_agent(blob: &[u8], algorithm: &str) -> Option<agent::Agent> {
        require_agent_enabled().ok()?;
        agent::Agent::connect_if_loaded(blob, algorithm)
    }

    // Unlock a key pair once for a batch. Hardware keys gain nothing, because
    // they ask for a touch either way.
    #[cfg(unix)]
    fn private_agent(
        private: &Path,
        blob: Vec<u8>,
        key: &SshKey,
        expected_commits: usize,
    ) -> Option<agent::Agent> {
        let software = matches!(key.algorithm(), "ssh-ed25519" | "ssh-rsa")
            || key.algorithm().starts_with("ecdsa-");
        if expected_commits < 2 || !software {
            return None;
        }
        agent::Agent::private(&agent_client().ok()?, private, blob, key.algorithm())
    }

    #[cfg(not(unix))]
    fn private_agent(
        _private: &Path,
        _blob: Vec<u8>,
        _key: &SshKey,
        _expected_commits: usize,
    ) -> Option<agent::Agent> {
        None
    }

    pub fn sign(&mut self, payload: &[u8]) -> Result<Vec<u8>, String> {
        if let Self::Agent(agent) = self {
            return agent.sign(payload);
        }
        let mut command = background_command(keygen()?);
        command.args(["-Y", "sign", "-n", "git", "-f"]);
        if let Self::File(path, public) = self {
            command.arg(companion(path, public)?);
        } else if let Self::Fallback(temporary) = self {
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_openssh_ed25519_vectors_and_rejects_changed_frames() {
        let key = SshKey::new(
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ7FClC/dd0YYc/9VtUSTNgwPHes0FVaKaXsN/Fqv9xl"
                .into(),
            None,
        )
        .unwrap();
        let pin = fingerprint(&key.public).unwrap();
        assert!(VerificationKey::new(&key, &pin.to_ascii_lowercase()).is_err());
        let key = VerificationKey::new(&key, &pin).unwrap();
        // ssh-keygen -Y sign -n git -O hashalg=sha256 / sha512 over "message".
        for body in [
            "U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgnsUKUL913Rhhz/1W1RJM2DA8d6\nzQVVoppew38Wq/3GUAAAADZ2l0AAAAAAAAAAZzaGEyNTYAAABTAAAAC3NzaC1lZDI1NTE5\nAAAAQHSR9YoK+XgyhkhwE9mEDv7w82890qcC1HB2abcLcegOtl5XIZfm4tkP5xZ7TassCj\nTWQNeesyYBIuEzz9bsLwU=",
            "U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgnsUKUL913Rhhz/1W1RJM2DA8d6\nzQVVoppew38Wq/3GUAAAADZ2l0AAAAAAAAAAZzaGE1MTIAAABTAAAAC3NzaC1lZDI1NTE5\nAAAAQH3H2GSTBmAyRB/EraUQoXYNemeZoFR1N/ms3NhRAATe/M8H8njH9veUt699VymjYc\nkD7Pc9bG2NsglJ4Bc/oAo=",
        ] {
            let armor = |v: &str| {
                format!("-----BEGIN SSH SIGNATURE-----\n{v}\n-----END SSH SIGNATURE-----\n")
                    .into_bytes()
            };
            assert_eq!(key.verify_crypto(&armor(body), b"message"), Some(true));
            assert_eq!(key.verify_crypto(&armor(body), b"changed"), Some(false));
            let bytes = decode_signature(&armor(body)).unwrap();
            for i in 0..bytes.len() {
                assert!(key.envelope(&bytes[..i]).is_none());
            }
            // Magic, version, key, namespace, reserved, hash and signature.
            for i in [0, 9, 64, 69, 75, 80, 95, bytes.len() - 1, bytes.len()] {
                let mut bad = bytes.clone();
                if i == bad.len() {
                    bad.push(0);
                } else {
                    bad[i] ^= 1;
                }
                assert_eq!(
                    key.verify_crypto(&armor(&base64_encode(&bad, true)), b"message"),
                    Some(false)
                );
            }
        }
        for armor in [
            &b""[..],
            b"-----BEGIN PGP SIGNATURE-----\n",
            b"-----BEGIN SSH SIGNATURE-----\n!!!!\n-----END SSH SIGNATURE-----\n",
        ] {
            assert_eq!(key.verify_crypto(armor, b"message"), Some(false));
        }
    }

    fn verification_key(public: &str) -> VerificationKey {
        let key = SshKey::new(public.into(), None).unwrap();
        VerificationKey::new(&key, &fingerprint(public).unwrap()).unwrap()
    }

    fn signature_armor(blob: &[u8]) -> Vec<u8> {
        let mut armor = b"-----BEGIN SSH SIGNATURE-----\n".to_vec();
        for line in base64_encode(blob, true).as_bytes().chunks(70) {
            armor.extend_from_slice(line);
            armor.push(b'\n');
        }
        armor.extend_from_slice(b"-----END SSH SIGNATURE-----\n");
        armor
    }

    fn wire(fields: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for field in fields {
            out.extend((field.len() as u32).to_be_bytes());
            out.extend_from_slice(field);
        }
        out
    }

    #[test]
    fn verifies_openssh_rsa_and_ecdsa_vectors_and_rejects_changed_frames() {
        let mut keys: Vec<(VerificationKey, Vec<Vec<u8>>)> = Vec::new();
        for line in include_str!("ssh/vectors.txt").lines() {
            match line.split_once(' ') {
                None | Some(("#", _)) => {}
                Some(("key", public)) => keys.push((verification_key(public), Vec::new())),
                Some((_, blob)) => {
                    let blob = base64_decode(blob).unwrap();
                    keys.last_mut().unwrap().1.push(blob);
                }
            }
        }
        assert_eq!(keys.len(), 4);
        for (index, (key, signatures)) in keys.iter().enumerate() {
            assert_eq!(signatures.len(), 2);
            for blob in signatures {
                let check = |blob: &[u8], payload: &[u8]| {
                    key.verify_crypto(&signature_armor(blob), payload)
                };
                assert_eq!(check(blob, b"message"), Some(true));
                assert_eq!(check(blob, b"changed"), Some(false));
                for (other, (key, _)) in keys.iter().enumerate() {
                    if other != index {
                        let armor = signature_armor(blob);
                        assert_eq!(key.verify_crypto(&armor, b"message"), Some(false));
                    }
                }
                for end in 0..blob.len() {
                    assert_eq!(check(&blob[..end], b"message"), Some(false));
                }
                for index in (0..blob.len()).step_by(5) {
                    let mut bad = blob.clone();
                    bad[index] ^= 1;
                    // An unfamiliar algorithm name or integer encoding goes to
                    // OpenSSH. Nothing altered can verify here.
                    assert_ne!(check(&bad, b"message"), Some(true), "byte {index}");
                }
                assert_eq!(check(&[&blob[..], &[0]].concat(), b"message"), Some(false));
            }
        }
    }

    // Rebuild a vector's envelope around different signature fields.
    fn reframed(key: &VerificationKey, fields: &[&[u8]]) -> Vec<u8> {
        let mut blob = b"SSHSIG\0\0\0\x01".to_vec();
        blob.extend(wire(&[&key.blob, b"git", b"", b"sha512", &wire(fields)]));
        signature_armor(&blob)
    }

    #[test]
    fn signature_algorithms_and_integers_follow_the_key() {
        let vectors: Vec<_> = include_str!("ssh/vectors.txt")
            .split("\nkey ")
            .skip(1)
            .map(|text| {
                let mut lines = text.lines();
                let key = verification_key(lines.next().unwrap());
                let blob = lines.find_map(|line| line.strip_prefix("sha512 ")).unwrap();
                let blob = base64_decode(blob).unwrap();
                let (_, _, mut signature) = key.envelope(&blob).unwrap();
                let kind = wire_string(&mut signature).unwrap().to_vec();
                let value = wire_string(&mut signature).unwrap().to_vec();
                (key, kind, value)
            })
            .collect();

        let (rsa, kind, value) = &vectors[0];
        assert_eq!(kind, b"rsa-sha2-512");
        let check = |fields: &[&[u8]]| rsa.verify_crypto(&reframed(rsa, fields), b"message");
        assert_eq!(check(&[b"rsa-sha2-512", value]), Some(true));
        assert_eq!(check(&[b"rsa-sha2-256", value]), Some(false));
        // SHA-1 signatures and certificates are up to OpenSSH's own policy.
        for name in [
            &b"ssh-rsa"[..],
            b"ssh-rsa-cert-v01@openssh.com",
            b"ssh-ed25519",
            b"",
        ] {
            assert_eq!(check(&[name, value]), None);
        }
        let long = [&[0], &value[..]].concat();
        assert_eq!(check(&[b"rsa-sha2-512", &long]), Some(false));
        assert_eq!(check(&[b"rsa-sha2-512", &value[1..]]), Some(false));
        assert_eq!(check(&[b"rsa-sha2-512", b""]), Some(false));
        assert_eq!(check(&[b"rsa-sha2-512"]), Some(false));
        assert_eq!(check(&[b"rsa-sha2-512", value, b""]), Some(false));

        for (key, kind, value) in &vectors[1..] {
            let check = |fields: &[&[u8]]| key.verify_crypto(&reframed(key, fields), b"message");
            let mut rest = &value[..];
            let r = wire_string(&mut rest).unwrap();
            let s = wire_string(&mut rest).unwrap();
            assert_eq!(check(&[kind, &wire(&[r, s])]), Some(true));
            assert_eq!(check(&[b"rsa-sha2-512", &wire(&[r, s])]), Some(false));
            let mut truncated = kind.clone();
            truncated.pop();
            assert_eq!(check(&[&truncated, &wire(&[r, s])]), Some(false));
            let padded = [&[0], r].concat();
            for (value, expected) in [
                (wire(&[s, r]), Some(false)),
                (wire(&[r]), Some(false)),
                (wire(&[r, s, b""]), Some(false)),
                (wire(&[b"", s]), Some(false)),
                (wire(&[r, b""]), Some(false)),
                (wire(&[&[0x80], s]), Some(false)),
                (wire(&[&[1], s]), Some(false)),
                (wire(&[&[0x7f; 100], s]), Some(false)),
                // OpenSSH accepts surplus zero bytes, so it has to decide.
                (wire(&[&[0], s]), None),
                (wire(&[&[0, 1], s]), None),
                (wire(&[&padded, s]), None),
            ] {
                assert_eq!(check(&[kind, &value]), expected);
            }
        }
    }

    #[test]
    fn unsupported_public_keys_leave_matching_signatures_to_openssh() {
        let text = |kind: &str, fields: &[&[u8]]| {
            let mut all = vec![kind.as_bytes()];
            all.extend_from_slice(fields);
            format!("{kind} {}", base64_encode(&wire(&all), true))
        };
        let mut short = vec![0x7f; 96];
        short[95] = 1;
        for public in [
            text("sk-ssh-ed25519@openssh.com", &[&[1; 32], b"ssh:"]),
            text(
                "sk-ecdsa-sha2-nistp256@openssh.com",
                &[b"nistp256", &[4; 65], b"ssh:"],
            ),
            text("ssh-mldsa-44", &[&[1; 32]]),
            // Too short, and a point that is not on the curve.
            text("ssh-rsa", &[&[1, 0, 1], &short]),
            text("ecdsa-sha2-nistp256", &[b"nistp256", &[4; 65]]),
        ] {
            let key = verification_key(&public);
            assert!(key.material.is_none(), "{public}");
            let armor = reframed(&key, &[b"anything", b"value"]);
            assert_eq!(key.verify_crypto(&armor, b"message"), None);
            // An envelope for another key is never worth a process.
            let other = verification_key(&text("ssh-ed25519", &[&[1; 32]]));
            let armor = reframed(&other, &[b"ssh-ed25519", &[0; 64]]);
            assert_eq!(key.verify_crypto(&armor, b"message"), Some(false));
        }
        // A small-order Ed25519 point stays a definite rejection.
        let mut identity = [0; 32];
        identity[0] = 1;
        let key = verification_key(&text("ssh-ed25519", &[&identity]));
        let signature = [&identity[..], &[0; 32]].concat();
        let armor = reframed(&key, &[b"ssh-ed25519", &signature]);
        assert_eq!(key.verify_crypto(&armor, b"message"), Some(false));
    }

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

    #[test]
    fn fingerprints_use_the_complete_ssh_wire_blob() {
        let data = "AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f";
        assert_eq!(
            fingerprint(&format!("ssh-ed25519 {data}")).unwrap(),
            "SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA"
        );
        for bad in [
            "ssh-ed25519 abc",
            "ssh-ed25519 abc\nmalformed",
            "ssh-ed25519 AQIDBA==",
            "ssh-ed25519 !!!",
            "ssh-ed25519 /////w==",
            &format!("ssh-rsa {data}"),
            &format!("ssh-ed25519 {data}AA=="),
        ] {
            assert!(fingerprint(bad).is_err(), "{bad:?}");
        }
        let blob = base64_decode(data).unwrap();
        for i in 0..blob.len() {
            assert!(valid_blob("ssh-ed25519", &blob[..i]).is_none());
        }
    }

    #[test]
    fn validate_algorithm_specific_wire_fields() {
        fn valid(kind: &str, fields: &[&[u8]]) -> bool {
            let mut blob = vec![];
            for field in std::iter::once(kind.as_bytes()).chain(fields.iter().copied()) {
                blob.extend_from_slice(&(field.len() as u32).to_be_bytes());
                blob.extend_from_slice(field);
            }
            valid_blob(kind, &blob).is_some()
        }
        let sk = "sk-ssh-ed25519@openssh.com";
        assert!(valid(sk, &[&[1; 32], b"ssh:"]));
        assert!(!valid(sk, &[&[1; 32]]));
        assert!(!valid(sk, &[&[1; 31], b"ssh:"]));
        assert!(valid("ssh-rsa", &[&[1, 0, 1], &[0, 128, 1]]));
        assert!(!valid("ssh-rsa", &[&[1, 0, 1], &[0, 1]]));
        assert!(!valid("ssh-rsa", &[&[1, 0, 1], &[128]]));
        assert!(valid("ecdsa-sha2-nistp256", &[b"nistp256", &[4; 65]]));
        assert!(!valid("ecdsa-sha2-nistp384", &[b"nistp256", &[4; 65]]));
        assert!(!valid("ecdsa-sha2-nistp256", &[b"nistp256", &[4; 64]]));
        assert!(valid(
            "sk-ecdsa-sha2-nistp256@openssh.com",
            &[b"nistp256", &[4; 65], b"ssh:"]
        ));
    }
}
