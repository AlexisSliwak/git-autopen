use std::collections::HashSet;
use std::env;
use std::ffi::OsStr;
#[cfg(windows)]
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::git::Git;
use crate::profile::normalize_fingerprint;

pub fn discover(git: &Git, explicit: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(explicit) = explicit {
        let candidate = resolve_candidate(explicit);
        validate_program(&candidate).map_err(|error| {
            format!(
                "the requested GnuPG program {} is not usable: {error}",
                explicit.display()
            )
        })?;
        return Ok(absolute_or_original(candidate));
    }

    let mut candidates = Vec::new();
    if let Some(configured) = git.global_config_value("gpg.openpgp.program")? {
        candidates.push(PathBuf::from(configured));
    }
    if let Some(configured) = git.global_config_value("gpg.program")? {
        candidates.push(PathBuf::from(configured));
    }
    if let Some(path) = find_on_path(OsStr::new("gpg")) {
        candidates.push(path);
    }
    if let Some(path) = find_on_path(OsStr::new("gpg2")) {
        candidates.push(path);
    }
    candidates.extend(git_for_windows_candidates(git)?);

    let mut seen = HashSet::new();
    let mut failures = Vec::new();
    for candidate in candidates {
        let candidate = resolve_candidate(&candidate);
        if !seen.insert(candidate.clone()) {
            continue;
        }
        match validate_program(&candidate) {
            Ok(()) => return Ok(absolute_or_original(candidate)),
            Err(error) => failures.push(format!("{} ({error})", candidate.display())),
        }
    }

    let detail = if failures.is_empty() {
        String::new()
    } else {
        format!(" Tried: {}.", failures.join(", "))
    };
    Err(format!(
        "could not find a usable GnuPG executable; pass --gpg-program <PATH>.{detail}"
    ))
}

pub fn validate_secret_signing_key(program: &Path, fingerprint: &str) -> Result<(), String> {
    let output = Command::new(program)
        .args([
            "--batch",
            "--no-tty",
            "--with-colons",
            "--with-fingerprint",
            "--with-subkey-fingerprint",
            "--list-secret-keys",
            "--",
            fingerprint,
        ])
        .output()
        .map_err(|error| format!("could not inspect the GnuPG keyring: {error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stderr = stderr.trim();
        return Err(if stderr.is_empty() {
            format!("GnuPG could not inspect secret key {fingerprint}")
        } else {
            format!("GnuPG could not inspect secret key {fingerprint}: {stderr}")
        });
    }

    let listing = String::from_utf8(output.stdout)
        .map_err(|_| "GnuPG returned non-UTF-8 machine output".to_owned())?;
    validate_listing(&listing, fingerprint)
}

pub fn sign_payload(program: &Path, fingerprint: &str, payload: &[u8]) -> Result<Vec<u8>, String> {
    let mut child = Command::new(program)
        .args(["--status-fd=2", "-bsau", fingerprint])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start GnuPG: {error}"))?;

    let write_result = child
        .stdin
        .take()
        .ok_or_else(|| "could not open GnuPG standard input".to_owned())?
        .write_all(payload);
    if let Err(error) = write_result {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("could not send commit data to GnuPG: {error}"));
    }

    let output = child
        .wait_with_output()
        .map_err(|error| format!("could not wait for GnuPG: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            "GnuPG failed to sign commit data".to_owned()
        } else {
            format!("GnuPG failed to sign commit data: {detail}")
        });
    }
    if !output
        .stderr
        .windows(b"[GNUPG:] SIG_CREATED".len())
        .any(|window| window == b"[GNUPG:] SIG_CREATED")
    {
        return Err("GnuPG exited successfully without confirming a signature".to_owned());
    }
    if !output.stdout.starts_with(b"-----BEGIN PGP SIGNATURE-----")
        || !output
            .stdout
            .windows(b"-----END PGP SIGNATURE-----".len())
            .any(|window| window == b"-----END PGP SIGNATURE-----")
    {
        return Err("GnuPG returned a malformed OpenPGP signature".to_owned());
    }
    Ok(output.stdout)
}

fn validate_program(program: &Path) -> Result<(), String> {
    let output = Command::new(program)
        .arg("--version")
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("exited with {}", output.status));
    }

    let mut version = output.stdout;
    version.extend(output.stderr);
    let version = String::from_utf8_lossy(&version);
    if !version.contains("gpg (GnuPG)") {
        return Err("version output does not identify GnuPG".to_owned());
    }
    Ok(())
}

fn resolve_candidate(candidate: &Path) -> PathBuf {
    if candidate.components().count() == 1 {
        if let Some(resolved) = find_on_path(candidate.as_os_str()) {
            return resolved;
        }
    }
    candidate.to_path_buf()
}

#[cfg(windows)]
fn absolute_or_original(path: PathBuf) -> PathBuf {
    let absolute = std::path::absolute(&path).unwrap_or(path);
    if let Some(rendered) = absolute.to_str() {
        if let Some(unc) = rendered.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(ordinary) = rendered.strip_prefix(r"\\?\") {
            return PathBuf::from(ordinary);
        }
    }
    absolute
}

#[cfg(not(windows))]
fn absolute_or_original(path: PathBuf) -> PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}

fn find_on_path(program: &OsStr) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    let candidate = Path::new(program);
    if candidate.components().count() > 1 {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }

    #[cfg(windows)]
    let extensions: Vec<OsString> = {
        if candidate.extension().is_some() {
            vec![OsString::new()]
        } else {
            env::var_os("PATHEXT")
                .map(|value| {
                    value
                        .to_string_lossy()
                        .split(';')
                        .filter(|extension| !extension.is_empty())
                        .map(OsString::from)
                        .collect()
                })
                .unwrap_or_else(|| {
                    vec![
                        OsString::from(".COM"),
                        OsString::from(".EXE"),
                        OsString::from(".BAT"),
                        OsString::from(".CMD"),
                    ]
                })
        }
    };

    for directory in env::split_paths(&path) {
        #[cfg(windows)]
        for extension in &extensions {
            let mut name = program.to_os_string();
            name.push(extension);
            let full = directory.join(name);
            if full.is_file() {
                return Some(full);
            }
        }

        #[cfg(not(windows))]
        {
            let full = directory.join(program);
            if full.is_file() {
                use std::os::unix::fs::PermissionsExt;
                if full
                    .metadata()
                    .is_ok_and(|metadata| metadata.permissions().mode() & 0o111 != 0)
                {
                    return Some(full);
                }
            }
        }
    }
    None
}

fn git_for_windows_candidates(git: &Git) -> Result<Vec<PathBuf>, String> {
    if !cfg!(windows) {
        return Ok(Vec::new());
    }

    let mut roots = Vec::new();
    if let Some(exec_path) = git.exec_path()? {
        roots.push(PathBuf::from(exec_path));
    }
    let git_program = PathBuf::from(git.program());
    if git_program.components().count() > 1 {
        roots.push(git_program);
    }

    let mut candidates = Vec::new();
    for root in roots {
        let starting_point = if root.is_file() {
            root.parent().unwrap_or(&root)
        } else {
            &root
        };
        for ancestor in starting_point.ancestors() {
            candidates.push(ancestor.join("usr").join("bin").join("gpg.exe"));
        }
    }
    Ok(candidates)
}

#[derive(Debug)]
struct KeyRecord {
    valid: bool,
    secret_available: bool,
    signing: bool,
    aggregate_signing: bool,
    fingerprint: Option<String>,
}

#[derive(Debug)]
struct KeyBundle {
    primary: KeyRecord,
    subkeys: Vec<KeyRecord>,
}

#[derive(Clone, Copy, Debug)]
enum PendingRecord {
    Primary,
    Subkey(usize),
}

fn validate_listing(listing: &str, requested: &str) -> Result<(), String> {
    let bundles = parse_listing(listing)?;
    let requested = normalize_fingerprint(requested)?;
    let mut matches = bundles
        .into_iter()
        .filter(|bundle| bundle.primary.fingerprint.as_deref() == Some(&requested));

    let Some(bundle) = matches.next() else {
        return Err(format!(
            "no secret primary key exactly matches fingerprint {requested}"
        ));
    };
    if matches.next().is_some() {
        return Err(format!(
            "multiple secret primary keys match fingerprint {requested}"
        ));
    }
    if !bundle.primary.valid {
        return Err(format!(
            "secret key {requested} is revoked, expired, or disabled"
        ));
    }
    if !(bundle.primary.aggregate_signing || bundle.primary.signing) {
        return Err(format!("secret key {requested} has no signing capability"));
    }
    if !std::iter::once(&bundle.primary)
        .chain(bundle.subkeys.iter())
        .any(|record| record.valid && record.secret_available && record.signing)
    {
        return Err(format!(
            "secret key {requested} has no usable secret signing key material"
        ));
    }
    Ok(())
}

fn parse_listing(listing: &str) -> Result<Vec<KeyBundle>, String> {
    let mut bundles = Vec::new();
    let mut current: Option<KeyBundle> = None;
    let mut pending = None;

    for line in listing.lines() {
        let fields: Vec<_> = line.split(':').collect();
        match fields.first().copied() {
            Some("sec") => {
                if let Some(bundle) = current.take() {
                    bundles.push(bundle);
                }
                current = Some(KeyBundle {
                    primary: parse_key_record(&fields),
                    subkeys: Vec::new(),
                });
                pending = Some(PendingRecord::Primary);
            }
            Some("ssb") => {
                if let Some(bundle) = current.as_mut() {
                    bundle.subkeys.push(parse_key_record(&fields));
                    pending = Some(PendingRecord::Subkey(bundle.subkeys.len() - 1));
                }
            }
            Some("fpr") => {
                let Some(raw_fingerprint) = fields.get(9) else {
                    return Err(
                        "GnuPG returned a fingerprint record without a fingerprint".to_owned()
                    );
                };
                let fingerprint = normalize_fingerprint(raw_fingerprint).map_err(|_| {
                    "GnuPG returned a malformed fingerprint in machine output".to_owned()
                })?;
                if let (Some(bundle), Some(record)) = (current.as_mut(), pending.take()) {
                    match record {
                        PendingRecord::Primary => {
                            bundle.primary.fingerprint = Some(fingerprint);
                        }
                        PendingRecord::Subkey(index) => {
                            bundle.subkeys[index].fingerprint = Some(fingerprint);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(bundle) = current {
        bundles.push(bundle);
    }

    for bundle in &bundles {
        if bundle.primary.fingerprint.is_none() {
            return Err("GnuPG returned a secret key without a primary fingerprint".to_owned());
        }
    }
    Ok(bundles)
}

fn parse_key_record(fields: &[&str]) -> KeyRecord {
    let validity = fields.get(1).copied().unwrap_or_default();
    let capabilities = fields.get(11).copied().unwrap_or_default();
    let secret_marker = fields.get(14).copied().unwrap_or_default();
    let unusable_validity = matches!(
        validity.as_bytes().first().copied(),
        Some(b'i' | b'd' | b'r' | b'e')
    );

    KeyRecord {
        valid: !unusable_validity && !capabilities.contains('D'),
        secret_available: secret_marker != "#",
        signing: capabilities.contains('s'),
        aggregate_signing: capabilities.contains('S'),
        fingerprint: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRIMARY: &str = "0123456789012345678901234567890123456789";
    const SUBKEY: &str = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";

    fn primary_line(validity: &str, capabilities: &str, marker: &str) -> String {
        format!("sec:{validity}:255:22:KEY:0:0::u:::{capabilities}:::{marker}::ed25519::0:")
    }

    fn subkey_line(validity: &str, capabilities: &str, marker: &str) -> String {
        format!("ssb:{validity}:255:22:SUB:0:0:::::{capabilities}:::{marker}::ed25519::0:")
    }

    fn fingerprint_line(fingerprint: &str) -> String {
        format!("fpr:::::::::{fingerprint}:")
    }

    #[test]
    fn accepts_usable_primary_signing_key() {
        let listing = format!(
            "{}\n{}\nuid:u::::::::Autopen Test <autopen@example.test>:\n",
            primary_line("u", "scSC", "+"),
            fingerprint_line(PRIMARY)
        );
        assert!(validate_listing(&listing, PRIMARY).is_ok());
    }

    #[test]
    fn accepts_certification_primary_with_signing_subkey() {
        let listing = format!(
            "{}\n{}\n{}\n{}\n",
            primary_line("u", "cSC", "+"),
            fingerprint_line(PRIMARY),
            subkey_line("u", "s", "+"),
            fingerprint_line(SUBKEY)
        );
        assert!(validate_listing(&listing, PRIMARY).is_ok());
    }

    #[test]
    fn accepts_offline_primary_with_usable_secret_signing_subkey() {
        let listing = format!(
            "{}\n{}\n{}\n{}\n",
            primary_line("u", "cSC", "#"),
            fingerprint_line(PRIMARY),
            subkey_line("u", "s", "+"),
            fingerprint_line(SUBKEY)
        );
        assert!(validate_listing(&listing, PRIMARY).is_ok());
    }

    #[test]
    fn rejects_stubs_expired_keys_and_keys_without_signing_capability() {
        let stub = format!(
            "{}\n{}\n",
            primary_line("u", "scSC", "#"),
            fingerprint_line(PRIMARY)
        );
        assert!(validate_listing(&stub, PRIMARY).is_err());

        let expired = format!(
            "{}\n{}\n",
            primary_line("e", "scSC", "+"),
            fingerprint_line(PRIMARY)
        );
        assert!(validate_listing(&expired, PRIMARY).is_err());

        let encryption = format!(
            "{}\n{}\n",
            primary_line("u", "ecEC", "+"),
            fingerprint_line(PRIMARY)
        );
        assert!(validate_listing(&encryption, PRIMARY).is_err());
    }

    #[test]
    fn requires_exact_primary_fingerprint() {
        let listing = format!(
            "{}\n{}\n{}\n{}\n",
            primary_line("u", "cSC", "+"),
            fingerprint_line(PRIMARY),
            subkey_line("u", "s", "+"),
            fingerprint_line(SUBKEY)
        );
        assert!(validate_listing(&listing, SUBKEY).is_err());
    }

    #[test]
    fn ignores_unknown_records_but_rejects_missing_fingerprint() {
        let with_unknown = format!(
            "tru::1:::::::\n{}\n{}\ngrp:::::::::opaque:\n",
            primary_line("u", "scSC", "+"),
            fingerprint_line(PRIMARY)
        );
        assert!(validate_listing(&with_unknown, PRIMARY).is_ok());
        assert!(parse_listing(&primary_line("u", "scSC", "+")).is_err());
    }
}
