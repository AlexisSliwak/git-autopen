pub(crate) mod crypto;
pub mod git;
pub mod gpg;
pub mod history;
pub mod process;
pub mod profile;
pub mod signing;
pub mod ssh;
pub mod update;

use git::Git;
use profile::{MatchField, Profile};
use std::path::Path;

pub fn configure(
    git: &Git,
    name: String,
    email: String,
    fingerprint: &str,
    match_field: MatchField,
    program: Option<&Path>,
) -> Result<Profile, String> {
    profile::validate_identity(&name, &email)?;
    let fingerprint = profile::normalize_fingerprint(fingerprint)?;
    // A key lookup can wait on a device. Compare the exact prior config bytes
    // afterwards, including malformed profiles that the user wants to repair.
    let previous = git.profile_bytes()?;
    let gpg_program = gpg::discover(git, program)?;
    gpg::validate_secret_signing_key(&gpg_program, &fingerprint)?;
    let profile = Profile {
        name,
        email,
        fingerprint,
        match_field,
        signer: profile::Signer::OpenPgp(gpg_program),
    };
    git.store_profile(&profile, previous.as_deref())?;
    Ok(profile)
}
