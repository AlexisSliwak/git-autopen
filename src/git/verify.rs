//! Bounded signature inspection, with every result correlated to its commit.

use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, mpsc};

use super::{BatchCatFile, Git, parse_signature_verification, validate_oid};
use crate::history::commit::{SignedCommit, extract_signature};
use crate::process::{PublicFile, check_status};
use crate::profile::{Profile, Signer};
use crate::{gpg, ssh};

const PARALLEL_THRESHOLD: usize = 4;
const MAX_WORKERS: usize = 16;
// Starting a thread costs about as much as several in-process checks.
const CHECKS_PER_WORKER: usize = 16;
const QUEUED_COMMITS: usize = 64;
pub(crate) const BATCH_BYTES: usize = 4 * 1024 * 1024;

impl Git {
    pub(crate) fn signature_verifier<'a>(&'a self, profile: &'a Profile) -> SignatureVerifier<'a> {
        SignatureVerifier::new(self, profile)
    }

    /// Return a result for each input, retaining order and repeated object IDs.
    pub fn signatures_match_profile(
        &self,
        oids: &[&str],
        profile: &Profile,
        reader: &mut Option<BatchCatFile>,
    ) -> Result<Vec<bool>, String> {
        if oids.is_empty() {
            return Ok(Vec::new());
        }
        self.signature_verifier(profile)
            .verify_oids(oids, self.reader(reader)?)
    }
}

/// Accepts the ID and bytes of a newly signed commit.
pub(crate) type Submit<'a> = dyn FnMut(&str, Vec<u8>) -> Result<(), String> + 'a;

pub(crate) struct SignatureVerifier<'a> {
    git: &'a Git,
    profile: &'a Profile,
    openpgp: gpg::VerificationKeys,
    ssh: OnceLock<Result<ssh::VerificationKey, String>>,
    allowed: OnceLock<Result<PublicFile, String>>,
    revocations: OnceLock<Result<Option<PathBuf>, String>>,
    ssh_revocation_ok: OnceLock<Result<bool, String>>,
    available: usize,
    pending: Vec<String>,
}

impl<'a> SignatureVerifier<'a> {
    fn new(git: &'a Git, profile: &'a Profile) -> Self {
        Self {
            git,
            profile,
            openpgp: gpg::VerificationKeys::default(),
            ssh: OnceLock::new(),
            allowed: OnceLock::new(),
            revocations: OnceLock::new(),
            ssh_revocation_ok: OnceLock::new(),
            available: std::thread::available_parallelism().map_or(1, |count| count.get()),
            pending: Vec::new(),
        }
    }

    // Read the effective policy once per operation, never once per worker or
    // for the lifetime of the desktop reader. OpenSSH handles both lists and KRLs.
    fn revocations(&self) -> Result<Option<&Path>, String> {
        self.revocations
            .get_or_init(|| {
                const KEY: &str = "gpg.ssh.revocationFile";
                let output = self
                    .git
                    .capture_config(&["--null", "--path", "--get", KEY])?;
                if output.status.code() == Some(1) && output.stdout.is_empty() {
                    return Ok(None);
                }
                check_status(&output, "Could not read gpg.ssh.revocationFile")?;
                let path = super::parse_null_config_value(output.stdout, KEY)?;
                if path.is_empty() {
                    return Err("gpg.ssh.revocationFile is empty.".into());
                }
                let command = self.git.command();
                let root = command.get_current_dir().unwrap_or(Path::new(""));
                Ok(Some(root.join(path)))
            })
            .as_ref()
            .map(|path| path.as_deref())
            .map_err(Clone::clone)
    }

    fn verify(&self, signed: &SignedCommit) -> Result<Option<bool>, String> {
        let SignedCommit { armor, payload } = signed;
        match &self.profile.signer {
            Signer::Ssh(key) => {
                let public = self
                    .ssh
                    .get_or_init(|| ssh::VerificationKey::new(key, &self.profile.fingerprint))
                    .as_ref()
                    .map_err(Clone::clone)?;
                match public.verify_crypto(armor, payload) {
                    Some(true) => self.not_revoked(key, signed).map(Some),
                    result => Ok(result),
                }
            }
            Signer::OpenPgp(program) => {
                if !armor.starts_with(b"-----BEGIN PGP SIGNATURE-----") {
                    return Ok(Some(false));
                }
                Ok(self
                    .openpgp
                    .verify(program, &self.profile.fingerprint, armor, payload))
            }
        }
    }

    // Every accepted signature uses the one pinned key, and a revocation list
    // or KRL applies to keys. One OpenSSH check of a good signature therefore
    // answers for the whole operation.
    fn not_revoked(&self, key: &ssh::SshKey, signed: &SignedCommit) -> Result<bool, String> {
        let Some(path) = self.revocations()? else {
            return Ok(true);
        };
        self.ssh_revocation_ok
            .get_or_init(|| self.verify_external(key, signed, Some(path)))
            .clone()
    }

    fn verify_external(
        &self,
        key: &ssh::SshKey,
        signed: &SignedCommit,
        revocations: Option<&Path>,
    ) -> Result<bool, String> {
        let allowed = self
            .allowed
            .get_or_init(|| {
                // Serialize the first capability probe with the shared
                // file. A failed probe can retry on the next request.
                ssh::keygen()?;
                key.allowed_signers()
            })
            .as_ref()
            .map_err(Clone::clone)?;
        let output = ssh::verify_external(allowed, &signed.payload, &signed.armor, revocations)?;
        Ok(output.status.success())
    }

    pub fn verify_raw_commit(&self, oid: &str, raw: &[u8]) -> Result<Option<bool>, String> {
        match extract_signature(raw, oid.len())? {
            None => Ok(Some(false)),
            Some(signed) => self.verify(&signed),
        }
    }

    pub fn check_new(&mut self, oid: &str, raw: &[u8]) -> Result<(), String> {
        match self.verify_raw_commit(oid, raw)? {
            Some(true) => Ok(()),
            Some(false) => Err(failed_verification(oid)),
            None => {
                self.pending.push(oid.to_owned());
                Ok(())
            }
        }
    }

    // Only unresolved signatures require installed objects. Don't re-export
    // public keys or repeat the in-process OpenPGP work after index-pack.
    pub fn verify_signed(&self) -> Result<(), String> {
        let mut reader = None;
        for chunk in self.pending.chunks(BatchCatFile::MAX_REQUESTS) {
            // These are the canonical IDs of distinct objects from a validated
            // pack. Bound scratch space and stop before starting a later batch.
            let ids: Vec<_> = chunk.iter().map(String::as_str).collect();
            let results = match &self.profile.signer {
                Signer::OpenPgp(program) => self.git_verify(&ids, program)?,
                Signer::Ssh(_) => self.verify_oids(&ids, self.git.reader(&mut reader)?)?,
            };
            for (oid, valid) in ids.into_iter().zip(results) {
                if !valid {
                    return Err(failed_verification(oid));
                }
            }
        }
        Ok(())
    }

    fn git_verify(&self, ids: &[&str], program: &std::path::Path) -> Result<Vec<bool>, String> {
        map_partitions(ids, worker_count(ids.len(), self.available), |part| {
            inspect_batch(self.git, part, program, &self.profile.fingerprint)
        })
    }

    pub fn verify_oids(
        &self,
        oids: &[&str],
        batch: &mut BatchCatFile,
    ) -> Result<Vec<bool>, String> {
        let (canonical, positions) = unique_requests(oids)?;
        if canonical.is_empty() {
            return Ok(Vec::new());
        }
        let unique: Vec<_> = canonical.iter().map(AsRef::as_ref).collect();
        let mut results = Vec::with_capacity(unique.len());
        for chunk in unique.chunks(BatchCatFile::MAX_REQUESTS) {
            batch.queue_commits(chunk)?;
            // Never retain a full batch of arbitrarily large commit messages.
            let mut bodies = Vec::new();
            let mut size = 0;
            for (i, oid) in chunk.iter().enumerate() {
                let raw = batch.read_commit(oid)?;
                size += raw.len();
                bodies.push((*oid, raw));
                if size >= BATCH_BYTES || i + 1 == chunk.len() {
                    results.extend(self.verify_raw_batch(&bodies)?);
                    size = 0;
                    bodies.clear();
                }
            }
        }
        Ok(positions.into_iter().map(|i| results[i]).collect())
    }

    /// Verify commits that the caller has already read, in their given order.
    pub fn verify_raw_batch(&self, items: &[(&str, Vec<u8>)]) -> Result<Vec<bool>, String> {
        let workers =
            worker_count(items.len(), self.available).min(items.len().div_ceil(CHECKS_PER_WORKER));
        let checked = map_partitions(items, workers, |part| {
            part.iter()
                .map(|(oid, raw)| self.verify_raw_commit(oid, raw))
                .collect()
        })?;
        let unresolved: Vec<_> = items
            .iter()
            .zip(&checked)
            .filter_map(|(item, result)| result.is_none().then_some(item))
            .collect();
        let fallback = match &self.profile.signer {
            Signer::OpenPgp(program) => {
                let ids: Vec<_> = unresolved.iter().map(|(oid, _)| *oid).collect();
                self.git_verify(&ids, program)?
            }
            Signer::Ssh(key) => {
                let workers = worker_count(unresolved.len(), self.available);
                map_partitions(&unresolved, workers, |part| {
                    part.iter()
                        .map(|(oid, raw)| {
                            let Some(signed) = extract_signature(raw, oid.len())? else {
                                return Ok(false);
                            };
                            self.verify_external(key, &signed, self.revocations()?)
                        })
                        .collect()
                })?
            }
        };
        let mut fallback = fallback.into_iter();
        checked
            .into_iter()
            .map(|result| {
                result
                    .or_else(|| fallback.next())
                    .ok_or_else(|| "Missing signature verification result".into())
            })
            .collect()
    }

    /// Run `write` while a worker checks each commit that it submits. Submitting
    /// fails once a check has failed. The worker always finishes before this
    /// returns, and an earlier failed check takes priority over a later error.
    pub fn check_while<T>(
        &mut self,
        expected_commits: usize,
        write: impl FnOnce(&mut Submit<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        if expected_commits < 2 {
            return write(&mut |oid, raw| self.check_new(oid, &raw));
        }
        std::thread::scope(|scope| {
            let (send, receive) = mpsc::sync_channel::<(String, Vec<u8>)>(QUEUED_COMMITS);
            let (checked, finished) = mpsc::channel();
            let worker = std::thread::Builder::new()
                .spawn_scoped(scope, move || -> Result<(), String> {
                    for (oid, raw) in receive {
                        self.check_new(&oid, &raw)?;
                        let size = raw.len();
                        drop(raw);
                        let _ = checked.send(size);
                    }
                    Ok(())
                })
                .map_err(|error| {
                    format!("could not start signature verification worker: {error}")
                })?;
            // The worker drops both channel ends when a check fails.
            const STOPPED: &str = "signature verification stopped";
            let mut queued = 0;
            let result = write(&mut |oid, raw| {
                while queued != 0 && queued + raw.len() > BATCH_BYTES {
                    queued -= finished.recv().map_err(|_| STOPPED)?;
                }
                queued += raw.len();
                send.send((oid.to_owned(), raw)).map_err(|_| STOPPED.into())
            });
            drop(send);
            worker
                .join()
                .map_err(|_| "signature verification worker panicked")??;
            result
        })
    }
}

/// Existing signatures from one chunk of a walk. Checks them in bounded groups
/// without asking Git for the same commits again.
pub(crate) struct SignedCommits<'v, 'a, 'id> {
    verifier: &'v SignatureVerifier<'a>,
    group: Vec<(&'id str, Vec<u8>)>,
    positions: Vec<usize>,
    size: usize,
    oversized: Vec<(usize, &'id str)>,
    results: Vec<bool>,
}

impl<'a> SignatureVerifier<'a> {
    pub fn signed_commits<'v, 'id>(&'v self) -> SignedCommits<'v, 'a, 'id> {
        SignedCommits {
            verifier: self,
            group: Vec::new(),
            positions: Vec::new(),
            size: 0,
            oversized: Vec::new(),
            results: Vec::new(),
        }
    }
}

impl<'id> SignedCommits<'_, '_, 'id> {
    /// Larger commits are drained during the walk and read again one at a time.
    pub const MAX_BODY: usize = BATCH_BYTES;

    /// Add the next commit. `None` means that its body was too large to retain.
    pub fn push(&mut self, oid: &'id str, body: Option<Vec<u8>>) -> Result<(), String> {
        let position = self.results.len();
        self.results.push(false);
        let Some(body) = body else {
            self.oversized.push((position, oid));
            return Ok(());
        };
        self.size += body.len();
        self.group.push((oid, body));
        self.positions.push(position);
        if self.size >= BATCH_BYTES {
            self.check_group()?;
        }
        Ok(())
    }

    fn check_group(&mut self) -> Result<(), String> {
        let checked = self.verifier.verify_raw_batch(&self.group)?;
        for (position, valid) in self.positions.drain(..).zip(checked) {
            self.results[position] = valid;
        }
        self.group.clear();
        self.size = 0;
        Ok(())
    }

    /// Return one result per pushed commit. The reader must have no queued work.
    pub fn finish(mut self, batch: &mut BatchCatFile) -> Result<Vec<bool>, String> {
        self.check_group()?;
        let ids: Vec<_> = self.oversized.iter().map(|(_, oid)| *oid).collect();
        let checked = self.verifier.verify_oids(&ids, batch)?;
        for ((position, _), valid) in self.oversized.iter().zip(checked) {
            self.results[*position] = valid;
        }
        Ok(self.results)
    }
}

fn failed_verification(oid: &str) -> String {
    format!("rewritten commit {oid} did not verify with the configured fingerprint")
}

fn worker_count(count: usize, available: usize) -> usize {
    if count < PARALLEL_THRESHOLD {
        1
    } else {
        available.clamp(1, MAX_WORKERS).min(count)
    }
}

// Join every started worker explicitly, including after an error or panic. A
// failed batch must finish its child processes before callers can return/retry.
fn map_partitions<T: Sync, U: Send>(
    items: &[T],
    workers: usize,
    work: impl Fn(&[T]) -> Result<Vec<U>, String> + Sync,
) -> Result<Vec<U>, String> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    if workers <= 1 {
        return work(items);
    }
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        let mut spawn_error = None;
        for partition in items.chunks(items.len().div_ceil(workers)) {
            let work = &work;
            match std::thread::Builder::new().spawn_scoped(scope, move || work(partition)) {
                Ok(handle) => handles.push(handle),
                Err(error) => {
                    spawn_error = Some(format!(
                        "could not start signature verification worker: {error}"
                    ));
                    break;
                }
            }
        }
        let mut results = Vec::with_capacity(items.len());
        let mut first_error = None;
        for handle in handles {
            match handle.join() {
                Ok(Ok(values)) => results.extend(values),
                Ok(Err(error)) => {
                    first_error.get_or_insert(error);
                }
                Err(_) => {
                    first_error
                        .get_or_insert_with(|| "signature verification worker panicked".to_owned());
                }
            }
        }
        match first_error.or(spawn_error) {
            Some(error) => Err(error),
            None => Ok(results),
        }
    })
}

fn inspect_batch(
    git: &Git,
    oids: &[&str],
    program: &std::path::Path,
    fingerprint: &str,
) -> Result<Vec<bool>, String> {
    let mut input = Vec::with_capacity(oids.len() * 65);
    for oid in oids {
        input.extend_from_slice(oid.as_bytes());
        input.push(b'\n');
    }
    let mut command = git.command();
    // Temporary signatures may live beyond MAX_PATH on Windows.
    #[cfg(windows)]
    command.args(["-c", "core.longpaths=true"]);
    // Git infers signature type from the object, even with gpg.format set.
    // A different format cannot match and must not select a repository tool.
    command.args(["-c", "gpg.x509.program="]);
    let mut set_path = |prefix: &str, path: &std::path::Path| {
        let mut assignment = OsString::from(prefix);
        assignment.push(path);
        command.arg("-c").arg(assignment);
    };
    set_path("gpg.program=", program);
    set_path("gpg.openpgp.program=", program);
    command.args(["-c", "gpg.format=openpgp", "-c", "gpg.ssh.program="]);
    command.args([
        "show",
        "--no-patch",
        "--no-show-signature",
        "--no-notes",
        "--no-decorate",
        "--no-color",
        "--encoding=UTF-8",
        "--format=%H%x00%G?%x00%GP",
        "--no-walk=unsorted",
        "--stdin",
        "--",
    ]);
    let context = format!(
        "could not inspect signatures starting at commit {}",
        oids[0]
    );
    let output =
        crate::process::capture_with_input(&mut command, &input, "Git signature inspection")
            .map_err(|error| format!("{context}: {error}"))?;
    check_status(&output, context)?;
    parse_batch(&output.stdout, oids, fingerprint)
}

// Git emits a commit once even when requested repeatedly. Rewrites can legitimately
// converge on one object, so retain a mapping instead of rejecting repeated IDs.
fn unique_requests<'a>(oids: &[&'a str]) -> Result<(Vec<Cow<'a, str>>, Vec<usize>), String> {
    let mut indices = HashMap::with_capacity(oids.len());
    let mut unique = Vec::with_capacity(oids.len());
    let mut positions = Vec::with_capacity(oids.len());
    for &oid in oids {
        validate_oid(oid)?;
        let next = unique.len();
        let canonical = if oid.bytes().any(|byte| byte.is_ascii_uppercase()) {
            Cow::Owned(oid.to_ascii_lowercase())
        } else {
            Cow::Borrowed(oid)
        };
        let index = *indices.entry(canonical.clone()).or_insert_with(|| {
            unique.push(canonical);
            next
        });
        positions.push(index);
    }
    Ok((unique, positions))
}

fn parse_batch(output: &[u8], expected: &[&str], fingerprint: &str) -> Result<Vec<bool>, String> {
    let mut records = output.split_inclusive(|byte| *byte == b'\n');
    let mut results = Vec::with_capacity(expected.len());
    for oid in expected {
        let record = records.next().ok_or_else(|| {
            format!("Git returned no signature verification result for commit {oid}")
        })?;
        let separator = record.iter().position(|byte| *byte == 0).ok_or_else(|| {
            format!("Git returned malformed signature verification output for commit {oid}")
        })?;
        if !record[..separator].eq_ignore_ascii_case(oid.as_bytes()) {
            return Err(format!(
                "Git returned a signature verification result for an unexpected commit (expected {oid})"
            ));
        }
        let signer = parse_signature_verification(&record[separator + 1..])
            .map_err(|error| format!("could not inspect the signature on commit {oid}: {error}"))?;
        results.push(signer.is_some_and(|value| {
            if fingerprint.starts_with("SHA256:") {
                // SSH uses case-sensitive base64. A valid signature with an
                // unknown principal does not satisfy the pinned allowed list.
                record[separator + 1] == b'G' && value == fingerprint.as_bytes()
            } else {
                value.eq_ignore_ascii_case(fingerprint.as_bytes())
            }
        }));
    }
    if records.next().is_some() {
        return Err("Git returned extra signature verification results".to_owned());
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::MatchField;

    const FIRST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SECOND: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const FINGERPRINT: &str = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";

    #[test]
    fn ssh_requires_exact_base64_and_a_verified_principal() {
        let fingerprint = format!("SHA256:{}a", "A".repeat(42));
        let check = |status: char, value: &str| {
            parse_batch(
                format!("{FIRST}\0{status}\0{value}\n").as_bytes(),
                &[FIRST],
                &fingerprint,
            )
        };
        assert_eq!(check('G', &fingerprint).unwrap(), [true]);
        assert_eq!(check('U', &fingerprint).unwrap(), [false]);
        assert_eq!(check('B', &fingerprint).unwrap(), [false]);
        assert_eq!(
            check('G', &fingerprint.to_ascii_uppercase()).unwrap(),
            [false]
        );
        assert_eq!(check('G', FINGERPRINT).unwrap(), [false]);
        assert!(check('G', "SHA256:short").is_err());
    }

    #[test]
    fn parallelism_is_bounded_and_small_batches_remain_serial() {
        assert_eq!(worker_count(0, 8), 1);
        assert_eq!(worker_count(3, 8), 1);
        assert_eq!(worker_count(4, 0), 1);
        assert_eq!(worker_count(4, 8), 4);
        assert_eq!(worker_count(128, 1), 1);
        assert_eq!(worker_count(128, 2), 2);
        assert_eq!(worker_count(128, 128), 16);
    }

    #[test]
    fn partitions_preserve_order_and_do_not_lose_uneven_tails() {
        let items: Vec<_> = (0..35).collect();
        for workers in [1, 2, 3, 4] {
            assert_eq!(
                map_partitions(&items, workers, |part| Ok(part.to_vec())).unwrap(),
                items
            );
        }
        assert_eq!(
            map_partitions::<u8, u8>(&[], 4, |_| panic!("empty work must not start")).unwrap(),
            []
        );
    }

    #[test]
    fn failed_and_panicking_workers_are_all_joined() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        for panic in [false, true] {
            let completed = AtomicUsize::new(0);
            let result = map_partitions(&[0, 1, 2, 3], 4, |part| {
                if part[0] == 1 {
                    if panic {
                        panic!("fixture worker panic");
                    }
                    return Err("fixture worker error".to_owned());
                }
                completed.fetch_add(1, Ordering::SeqCst);
                Ok(part.to_vec())
            });
            assert_eq!(completed.load(Ordering::SeqCst), 3);
            assert_eq!(
                result.unwrap_err(),
                if panic {
                    "signature verification worker panicked"
                } else {
                    "fixture worker error"
                }
            );
        }
    }

    #[test]
    fn batch_results_preserve_commit_association_and_signature_status() {
        let output = format!("{FIRST}\0G\0{FINGERPRINT}\n{SECOND}\0N\0\r\n");
        assert_eq!(
            parse_batch(output.as_bytes(), &[FIRST, SECOND], FINGERPRINT).unwrap(),
            [true, false]
        );
        let sha256 = "c".repeat(64);
        let output = format!("{sha256}\0U\0{FINGERPRINT}\n");
        assert_eq!(
            parse_batch(
                output.as_bytes(),
                &[&sha256],
                &FINGERPRINT.to_ascii_lowercase()
            )
            .unwrap(),
            [true]
        );
    }

    #[test]
    fn batch_results_reject_missing_extra_reordered_and_malformed_records() {
        let first = format!("{FIRST}\0G\0{FINGERPRINT}\n");
        let second = format!("{SECOND}\0N\0\n");
        for output in [
            String::new(),
            first.clone(),
            format!("{first}{second}{first}"),
            format!("{second}{first}"),
            format!("{first}{first}"),
            format!("{first}{SECOND}\0N\0"),
            format!("{first}{SECOND}\0Q\0\n"),
            format!("{first}{SECOND}\0G\0\n"),
            format!("{first}{SECOND}\0N\0\0\n"),
            format!("{first}{SECOND}\0N\0\rjunk\n"),
        ] {
            assert!(parse_batch(output.as_bytes(), &[FIRST, SECOND], FINGERPRINT).is_err());
        }
    }

    #[test]
    fn repeated_requests_map_to_one_verification_without_losing_positions() {
        let uppercase = FIRST.to_ascii_uppercase();
        let (unique, positions) = unique_requests(&[FIRST, SECOND, &uppercase, SECOND]).unwrap();
        assert_eq!(unique, [FIRST, SECOND]);
        assert_eq!(positions, [0, 1, 0, 1]);
        let (unique, positions) = unique_requests(&[&uppercase, FIRST]).unwrap();
        assert_eq!(unique, [FIRST]);
        assert_eq!(positions, [0, 0]);
        assert!(unique_requests(&["HEAD"]).is_err());
        assert!(unique_requests(&["--all"]).is_err());
    }

    // Neither program exists, so any process these tests start is an error.
    fn without_programs() -> (Git, Profile) {
        let git = Git {
            program: "nonexistent-git-for-verification".into(),
            repository: None,
        };
        let profile = Profile {
            name: "Probe".into(),
            email: "probe@example.test".into(),
            fingerprint: FINGERPRINT.into(),
            match_field: MatchField::Author,
            signer: Signer::OpenPgp("nonexistent-gpg-for-verification".into()),
        };
        (git, profile)
    }

    // Without a signature the check fails at once. A well-formed signature that
    // only GnuPG can judge stays pending.
    fn raw_commit(pending: bool, size: usize) -> Vec<u8> {
        let mut raw = format!("tree {FIRST}\nauthor A <a> 0 +0000\ncommitter A <a> 0 +0000\n");
        if pending {
            // An empty version 4 signature with SHA-224 as its digest.
            raw.push_str("gpgsig -----BEGIN PGP SIGNATURE-----\n \n iAoEABYLAAAAAAAA\n -----END PGP SIGNATURE-----\n");
        }
        raw.push('\n');
        let mut raw = raw.into_bytes();
        raw.resize(raw.len() + size, b'x');
        raw
    }

    fn numbered(index: usize) -> String {
        format!("{index:040x}")
    }

    #[test]
    fn background_checks_see_every_commit_in_order_with_bounded_queues() {
        let (git, profile) = without_programs();
        // One commit is checked inline. The rest use the worker, including one
        // that is larger than the whole budget and more than fit the queue.
        for sizes in [
            vec![0],
            vec![10; 3 * QUEUED_COMMITS],
            vec![BATCH_BYTES + 1, 0, BATCH_BYTES + 1],
            vec![BATCH_BYTES / 2; 6],
        ] {
            let mut verifier = git.signature_verifier(&profile);
            let count = sizes.len();
            let result = verifier.check_while(count, |submit| {
                for (index, size) in sizes.into_iter().enumerate() {
                    submit(&numbered(index), raw_commit(true, size))?;
                }
                Ok("written")
            });
            assert_eq!(result.unwrap(), "written");
            let expected: Vec<_> = (0..count).map(numbered).collect();
            assert_eq!(verifier.pending, expected);
        }
    }

    #[test]
    fn a_failed_background_check_stops_the_writer_and_wins_over_its_error() {
        let (git, profile) = without_programs();
        for (count, failing) in [(1, 0), (2, 0), (2, 1), (500, 7), (500, 499)] {
            for size in [0, BATCH_BYTES / 2] {
                if size != 0 && count > 100 && failing > 10 {
                    continue;
                }
                let mut submitted = 0;
                let mut verifier = git.signature_verifier(&profile);
                let result = verifier.check_while(count, |submit| {
                    for index in 0..count {
                        submit(&numbered(index), raw_commit(index != failing, size))?;
                        submitted += 1;
                    }
                    Err::<(), _>("a later writer error".to_owned())
                });
                assert_eq!(result, Err(failed_verification(&numbered(failing))));
                // Only a bounded number of commits can follow the bad one.
                assert!(submitted <= failing + QUEUED_COMMITS + 3, "{submitted}");
            }
        }
    }

    #[test]
    fn a_writer_error_is_returned_after_the_queued_checks_finish() {
        let (git, profile) = without_programs();
        for count in [1, 2, 40] {
            let mut verifier = git.signature_verifier(&profile);
            let result = verifier.check_while(count, |submit| {
                for index in 0..count {
                    submit(&numbered(index), raw_commit(true, 100))?;
                }
                Err::<(), _>("signing failed".to_owned())
            });
            assert_eq!(result.unwrap_err(), "signing failed");
            assert_eq!(verifier.pending.len(), count);
        }
    }

    #[test]
    fn empty_verification_does_not_spawn_a_process() {
        let (git, profile) = without_programs();
        assert_eq!(
            git.signatures_match_profile(&[], &profile, &mut None)
                .unwrap(),
            []
        );
    }
}
