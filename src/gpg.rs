use crate::process::background_command;
use std::collections::HashSet;
use std::env;
use std::ffi::OsStr;
#[cfg(windows)]
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::git::Git;
use crate::process::check_status;
mod key;
use key::validate_listing;

pub fn discover(git: &Git, explicit: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(explicit) = explicit {
        return usable_program(resolve_candidate(explicit)).map_err(|error| {
            format!(
                "the requested GnuPG program {} is not usable: {error}",
                explicit.display()
            )
        });
    }

    let mut seen = HashSet::new();
    let mut failures = Vec::new();
    let mut try_candidate = |candidate: PathBuf| {
        if !seen.insert(candidate.clone()) {
            return None;
        }
        match usable_program(candidate.clone()) {
            Ok(program) => Some(program),
            Err(error) => {
                failures.push(format!("{} ({error})", candidate.display()));
                None
            }
        }
    };

    // Resolve fallbacks only when needed: a usable preferred program must not
    // depend on later configuration queries or Git-for-Windows discovery.
    for key in ["gpg.openpgp.program", "gpg.program"] {
        if let Some(configured) = git.global_config_value(key)? {
            if let Some(program) = try_candidate(resolve_candidate(Path::new(&configured))) {
                return Ok(program);
            }
        }
    }
    for name in ["gpg", "gpg2"] {
        if let Some(program) = find_on_path(OsStr::new(name), &mut try_candidate) {
            return Ok(program);
        }
    }
    for candidate in git_for_windows_candidates(git)? {
        if let Some(program) = try_candidate(candidate) {
            return Ok(program);
        }
    }

    let detail = if failures.is_empty() {
        String::new()
    } else {
        format!(" Tried: {}.", failures.join(", "))
    };
    Err(format!(
        "could not find a usable GnuPG executable; choose the executable in Signing profile.{detail}"
    ))
}

pub fn validate_secret_signing_key(program: &Path, fingerprint: &str) -> Result<(), String> {
    let output = background_command(program)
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

    check_status(
        &output,
        format_args!("GnuPG could not inspect secret key {fingerprint}"),
    )?;
    validate_listing(&output.stdout, fingerprint)
}

pub fn sign_payload(program: &Path, fingerprint: &str, payload: &[u8]) -> Result<Vec<u8>, String> {
    let output = crate::process::capture_with_input(
        background_command(program).args([
            "--status-fd=2",
            "--no-textmode",
            "--output",
            "-",
            "--armor",
            "--detach-sign",
            "--local-user",
            fingerprint,
        ]),
        payload,
        "GnuPG",
    )?;
    check_status(&output, "GnuPG failed to sign commit data")?;
    validate_signature_status(&output.stderr)?;
    if !has_signature_armor(&output.stdout) {
        return Err("GnuPG returned a malformed OpenPGP signature".to_owned());
    }
    Ok(output.stdout)
}

fn has_signature_armor(output: &[u8]) -> bool {
    let mut lines = output.trim_ascii_end().split(|byte| *byte == b'\n');
    let begin = lines.next().unwrap_or_default();
    begin.strip_suffix(b"\r").unwrap_or(begin) == b"-----BEGIN PGP SIGNATURE-----"
        && lines.next_back() == Some(b"-----END PGP SIGNATURE-----".as_slice())
}

fn validate_signature_status(status: &[u8]) -> Result<(), String> {
    let mut created = status
        .split(|byte| *byte == b'\n')
        .filter_map(|line| line.strip_prefix(b"[GNUPG:] SIG_CREATED "));
    let record = created
        .next()
        .ok_or_else(|| "GnuPG exited successfully without confirming a signature".to_owned())?;
    if created.next().is_some() {
        return Err("GnuPG created multiple signatures; check additional local-user entries in your GnuPG configuration and retry with a single signing key".to_owned());
    }
    // SIG_CREATED lists the type, public-key algorithm, hash algorithm, and class first.
    let mut fields = record
        .split(u8::is_ascii_whitespace)
        .filter(|field| !field.is_empty());
    if fields.next().and_then(|kind| kind.first()) != Some(&b'D') || fields.nth(2) != Some(b"00") {
        return Err("GnuPG did not confirm a detached binary signature".to_owned());
    }
    Ok(())
}

fn usable_program(path: PathBuf) -> Result<PathBuf, String> {
    let path = absolute_or_original(path)?;
    validate_program(&path)?;
    Ok(path)
}

fn validate_program(program: &Path) -> Result<(), String> {
    let output = background_command(program)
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
        if let Some(resolved) = find_on_path(candidate.as_os_str(), Some) {
            return resolved;
        }
    }
    candidate.to_path_buf()
}

#[cfg(windows)]
fn absolute_or_original(path: PathBuf) -> Result<PathBuf, String> {
    if path.components().count() == 1 && !path.is_file() {
        return Ok(path);
    }
    let absolute = std::path::absolute(&path).unwrap_or(path);
    compatible_program_path(absolute)
}

#[cfg(not(windows))]
fn absolute_or_original(path: PathBuf) -> Result<PathBuf, String> {
    Ok(std::path::absolute(&path).unwrap_or(path))
}

// Both direct signing and Git's verifier must select the executable that was
// requested. Recheck stored profiles as well as newly discovered candidates.
pub fn compatible_program_path(path: PathBuf) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Ok(path);
        };
        let suffix = match prefix.kind() {
            Prefix::VerbatimDisk(_) => r"\\?\",
            Prefix::VerbatimUNC(_, _) => r"\\?\UNC\",
            Prefix::Verbatim(_) | Prefix::DeviceNS(_) => {
                return Err("GnuPG device paths cannot be passed safely to Git; use an ordinary executable path".to_owned());
            }
            _ => return Ok(path),
        };
        let rendered = path.to_str().ok_or("GnuPG verbatim path cannot be represented safely for Git; use an ordinary executable path")?;
        let remainder = rendered
            .strip_prefix(suffix)
            .ok_or("unsupported GnuPG verbatim path prefix")?;
        let ordinary = if matches!(prefix.kind(), Prefix::VerbatimUNC(_, _)) {
            PathBuf::from(format!(r"\\{remainder}"))
        } else {
            PathBuf::from(remainder)
        };
        let original_target = std::fs::canonicalize(&path)
            .map_err(|error| format!("could not resolve requested GnuPG verbatim path: {error}"))?;
        let ordinary_target = std::fs::canonicalize(&ordinary).map_err(|error| {
            format!("could not resolve an equivalent ordinary GnuPG path for Git: {error}")
        })?;
        if original_target != ordinary_target {
            return Err("GnuPG verbatim path would select a different executable through Git; use an ordinary executable path that preserves the intended target".to_owned());
        }
        Ok(ordinary)
    }
    #[cfg(not(windows))]
    Ok(path)
}

// Explicit names use the first executable on PATH. Automatic discovery continues
// after a candidate fails its version probe, stopping at the first usable GnuPG.
fn find_on_path(
    program: &OsStr,
    mut accept: impl FnMut(PathBuf) -> Option<PathBuf>,
) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    #[cfg(windows)]
    let extensions: Vec<OsString> = {
        if Path::new(program).extension().is_some() {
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
                if let Some(program) = accept(full) {
                    return Some(program);
                }
            }
        }

        #[cfg(not(windows))]
        {
            let full = directory.join(program);
            use std::os::unix::fs::PermissionsExt;
            if full.metadata().is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            }) {
                if let Some(program) = accept(full) {
                    return Some(program);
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

/// Discover from user-level settings or the native picker. Opening a repo never
/// launches the GnuPG path stored in its profile just to enumerate keys.
pub fn signing_fingerprints(git: &Git, explicit: Option<&Path>) -> Result<Vec<String>, String> {
    let program = discover(git, explicit)?;
    let output = background_command(program)
        .args([
            "--batch",
            "--no-tty",
            "--with-colons",
            "--with-fingerprint",
            "--with-subkey-fingerprint",
            "--list-secret-keys",
        ])
        .output()
        .map_err(|error| format!("Could not read local signing keys: {error}"))?;
    check_status(&output, "Could not read local signing keys")?;
    key::usable_fingerprints(&output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_confirmation_requires_an_exact_status_record() {
        for status in [
            b"[GNUPG:] SIG_CREATED D 22 10 00 1 FPR\n".as_slice(),
            b"diagnostic\r\n[GNUPG:] SIG_CREATED D 22 10 00 1 FPR\r\n",
            b"[GNUPG:] SIG_CREATED D 22 10 00 1 FPR",
        ] {
            assert!(validate_signature_status(status).is_ok());
        }
        for status in [
            b"".as_slice(),
            b"diagnostic mentioning [GNUPG:] SIG_CREATED D 22 10 00 1 FPR\n",
            b"[GNUPG:] SIG_CREATED_EXTRA D 22 10 00 1 FPR\n",
            b"[GNUPG:] SIG_CREATED\n",
        ] {
            assert!(
                validate_signature_status(status)
                    .unwrap_err()
                    .contains("without confirming")
            );
        }
    }

    #[test]
    fn additional_signature_confirmation_explains_configuration_conflict() {
        for newline in ["\n", "\r\n"] {
            let status = format!(
                "[GNUPG:] SIG_CREATED D 22 10 00 1 FIRST{newline}diagnostic{newline}[GNUPG:] SIG_CREATED D 22 10 00 1 SECOND{newline}"
            );
            let error = validate_signature_status(status.as_bytes()).unwrap_err();
            assert!(error.contains("multiple signatures"));
            assert!(error.contains("local-user"));
        }
    }

    #[test]
    fn requires_a_detached_binary_signature_class() {
        for record in ["D 22 10 01 1 FPR", "S 22 10 00 1 FPR", "D 22 10"] {
            let status = format!("[GNUPG:] SIG_CREATED {record}\n");
            assert!(
                validate_signature_status(status.as_bytes())
                    .unwrap_err()
                    .contains("detached binary signature")
            );
        }
    }

    #[test]
    fn armor_delimiters_must_bound_the_output() {
        let armor = "-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----";
        assert!(has_signature_armor(armor.as_bytes()));
        assert!(has_signature_armor(format!("{armor}\n").as_bytes()));
        assert!(has_signature_armor(armor.replace('\n', "\r\n").as_bytes()));
        assert!(!has_signature_armor(
            format!("{armor}\ntrailing output").as_bytes()
        ));
        assert!(!has_signature_armor(
            armor
                .replace("BEGIN PGP SIGNATURE-----", "BEGIN PGP SIGNATURE-----x")
                .as_bytes()
        ));
    }

    #[cfg(windows)]
    #[test]
    fn device_paths_are_refused_before_access() {
        for path in [r"\\.\pipe\gpg", r"\\?\Volume{fixture}\gpg.exe"] {
            assert!(
                compatible_program_path(PathBuf::from(path))
                    .unwrap_err()
                    .contains("device paths")
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn non_unicode_verbatim_paths_are_refused_before_access() {
        use std::os::windows::ffi::OsStringExt;
        let mut units: Vec<_> = r"\\?\C:\fixture\".encode_utf16().collect();
        units.push(0xd800);
        assert!(
            compatible_program_path(PathBuf::from(OsString::from_wide(&units)))
                .unwrap_err()
                .contains("cannot be represented safely")
        );
    }

    #[cfg(windows)]
    #[test]
    fn unresolved_bare_program_is_not_rewritten_to_the_current_directory() {
        let program = PathBuf::from("definitely-not-a-local-gpg-program");
        assert_eq!(absolute_or_original(program.clone()).unwrap(), program);
    }
}
