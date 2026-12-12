//! Desktop key discovery, explicit signing proof and repository-local setup.
//! The renderer selects fingerprints. Native paths come from discovery or the
//! trusted main-process picker. Neither Git aliases nor defaultKeyCommand run.
use crate::git::Git;
use crate::process::{PublicFile, background_command, capture_with_input, check_status};
use crate::profile::{MatchField, Profile, Signer, normalize_fingerprint, validate_identity};
use crate::{gpg, ssh};
use std::path::{Path, PathBuf};

pub fn program(git: &Git, mode: &str, path: &Path) -> Result<Option<PathBuf>, String> {
    match mode {
        "keep" if path.as_os_str().is_empty() => {
            Ok(Some(git.load_profile()?.gpg_program()?.to_path_buf()))
        }
        "pick" if path.is_absolute() => Ok(Some(path.to_path_buf())),
        "auto" if path.as_os_str().is_empty() => Ok(None),
        _ => Err("Choose a GnuPG executable or use automatic discovery.".into()),
    }
}

fn prefer_gpg(hint: &str, key: &gpg::Description) -> bool {
    let hint = hint.trim_end_matches('!').to_ascii_uppercase();
    let hint = hint.trim_start_matches("0X");
    hint.len() >= 16
        && std::iter::once(&key.fingerprint)
            .chain(&key.signing_subkeys)
            .any(|id| id.ends_with(hint))
}

pub fn discover(git: &Git, mode: &str, path: &Path) -> Result<Vec<String>, String> {
    let preferred = git.config_hint("user.signingkey");
    let mut fields = vec![
        git.config_hint("user.name"),
        git.config_hint("user.email"),
        git.config_hint("gpg.format").to_ascii_lowercase(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
    ];
    let picked = mode == "ssh-pick";
    if !picked {
        let gpg_path = program(git, mode, path)?;
        match gpg::keyring(git, gpg_path.as_deref(), None) {
            Ok((program, keys)) => {
                fields[3] = program.display().to_string();
                for key in keys {
                    fields.extend([
                        "gpg".into(),
                        key.fingerprint.clone(),
                        key.identities.join("\n"),
                        if key.signing_subkeys.is_empty() {
                            "OpenPGP"
                        } else {
                            "OpenPGP · signing subkey"
                        }
                        .into(),
                        key.issue.into(),
                        if prefer_gpg(&preferred, &key) {
                            "1"
                        } else {
                            "0"
                        }
                        .into(),
                    ]);
                }
            }
            Err(error) => fields[4] = error,
        }
    }
    match ssh::discover(git, &preferred, picked.then_some(path)) {
        Ok((keys, warning)) => {
            if picked && keys.is_empty() {
                return Err(
                    "OpenSSH could not read this public key. Choose an OpenSSH .pub file.".into(),
                );
            }
            fields[5] = warning;
            fields[6] = ssh::keygen()?.display().to_string();
            for candidate in keys {
                // A .pub chosen outside ~/.ssh may have its private half in
                // an agent. Bind the chosen source at discovery time only.
                let agent = candidate.key.file.is_none() || (picked && candidate.key.in_agent());
                let kind = if agent {
                    "ssh-agent"
                } else if picked {
                    "ssh-pick"
                } else {
                    "ssh-file"
                };
                fields.extend([
                    kind.into(),
                    candidate.fingerprint,
                    candidate.label,
                    candidate.key.algorithm().into(),
                    if agent || candidate.available {
                        ""
                    } else {
                        "Public key only · load this key in your SSH agent"
                    }
                    .into(),
                    if candidate.preferred { "1" } else { "0" }.into(),
                ]);
            }
        }
        Err(error) if picked => return Err(error),
        Err(error) => fields[5] = error,
    }
    Ok(fields)
}

pub struct Selection<'a> {
    pub name: &'a str,
    pub email: &'a str,
    pub fingerprint: &'a str,
    pub field: MatchField,
    pub mode: &'a str,
    pub path: &'a Path,
}

impl Selection<'_> {
    fn resolve(&self, git: &Git) -> Result<Profile, String> {
        let (signer, fingerprint) = match self.mode {
            "ssh-keep" => {
                let profile = git.load_profile()?;
                if !matches!(profile.signer, Signer::Ssh(_))
                    || profile.fingerprint != self.fingerprint
                {
                    return Err("The saved SSH key changed. Select it again.".into());
                }
                (profile.signer, profile.fingerprint)
            }
            "ssh-agent" | "ssh-file" | "ssh-pick" => {
                let picked = (self.mode == "ssh-pick").then_some(self.path);
                let (keys, _) = ssh::discover(git, "", picked)?;
                let candidate = keys.into_iter().find(|entry| entry.fingerprint == self.fingerprint
                    && entry.key.file.is_none() == (self.mode == "ssh-agent"))
                    .ok_or("The SSH key is no longer available. Unlock your agent or check the public key file and refresh.")?;
                if !candidate.available {
                    return Err("Only a public key was found. Load the matching key into your SSH agent and refresh.".into());
                }
                (Signer::Ssh(candidate.key), candidate.fingerprint)
            }
            _ => {
                let fingerprint = normalize_fingerprint(self.fingerprint)?;
                let chosen = program(git, self.mode, self.path)?;
                let program = if let Some(path) = chosen {
                    gpg::discover(git, Some(&path))?
                } else {
                    gpg::keyring(git, None, Some(&fingerprint))?.0
                };
                gpg::validate_secret_signing_key(&program, &fingerprint)?;
                (Signer::OpenPgp(program), fingerprint)
            }
        };
        Profile {
            name: self.name.into(),
            email: self.email.into(),
            fingerprint,
            match_field: self.field,
            signer,
        }
        .ready()
    }

    pub fn save(&self, git: &Git) -> Result<(), String> {
        validate_identity(self.name, self.email)?;
        let previous = git.profile_bytes()?;
        let profile = self.resolve(git)?;
        git.store_profile(&profile, previous.as_deref())
    }

    /// Export only the pinned public identity, on explicit user request.
    pub fn public_key(&self, git: &Git) -> Result<String, String> {
        let profile = self.resolve(git)?;
        let program = match profile.signer {
            Signer::OpenPgp(program) => program,
            Signer::Ssh(key) => return Ok(key.public),
        };
        let (bytes, clipped) = crate::process::bounded_output(
            background_command(program).args([
                "--batch",
                "--no-tty",
                "--armor",
                "--export-options",
                "export-minimal",
                "--output",
                "-",
                "--export",
                "--",
                &profile.fingerprint,
            ]),
            2 * 1024 * 1024,
            "GnuPG could not export the public key",
        )?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| "Invalid armored public key.")?
            .trim_ascii_end();
        if clipped
            || !text.starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----")
            || !text.ends_with("-----END PGP PUBLIC KEY BLOCK-----")
            || text.contains('\0')
            || text.matches("-----BEGIN").count() != 1
            || text.matches("-----END").count() != 1
        {
            return Err("GnuPG did not return one complete armored public key.".into());
        }
        Ok(text.to_string())
    }

    pub fn test(&self, git: &Git) -> Result<(), String> {
        // Fixed, recognizable text that cannot be parsed as a Git object.
        const PROOF: &[u8] = b"Git Autopen local signing check\n";
        let profile = self.resolve(git)?;
        let signature = profile.sign(PROOF)?;
        match profile.signer {
            Signer::Ssh(key) => key.verify_proof(PROOF, &signature),
            Signer::OpenPgp(program) => {
                let file = PublicFile::create(&signature)?;
                let output = capture_with_input(
                    background_command(&program)
                        .args([
                            "--batch",
                            "--no-tty",
                            "--no-auto-key-retrieve",
                            "--status-fd=1",
                            "--verify",
                        ])
                        .arg(&file.0)
                        .arg("-"),
                    PROOF,
                    "GnuPG verification",
                )?;
                check_status(&output, "GnuPG could not verify the test signature")?;
                let valid = String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .filter_map(|line| line.strip_prefix("[GNUPG:] VALIDSIG "))
                    .any(|record| {
                        let fields: Vec<_> = record.split_ascii_whitespace().collect();
                        fields
                            .get(9)
                            .or_else(|| fields.first())
                            .is_some_and(|id| *id == profile.fingerprint)
                    });
                if !valid {
                    return Err("The test signature did not verify against the selected primary fingerprint.".into());
                }
                Ok(())
            }
        }
    }
}
