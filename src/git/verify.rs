//! Bounded signature inspection, with every result correlated to its commit.

use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::OsString;

use super::{Git, parse_signature_verification, validate_oid};
use crate::process::check_status;
use crate::profile::{Profile, Signer};

const BATCH_SIZE: usize = 128;
const PARALLEL_THRESHOLD: usize = 32;
const MAX_WORKERS: usize = 4;

impl Git {
    /// Return a result for each input, retaining order and repeated object IDs.
    pub fn signatures_match_profile(
        &self,
        oids: &[&str],
        profile: &Profile,
    ) -> Result<Vec<bool>, String> {
        let mut results = Vec::with_capacity(oids.len());
        for chunk in oids.chunks(BATCH_SIZE) {
            let (unique, positions) = unique_requests(chunk)?;
            let available = std::thread::available_parallelism().map_or(1, |count| count.get());
            let verified =
                map_partitions(&unique, worker_count(unique.len(), available), |oids| {
                    inspect_batch(self, oids, profile)
                })?;
            results.extend(positions.into_iter().map(|index| verified[index]));
        }
        Ok(results)
    }
}

fn worker_count(count: usize, available: usize) -> usize {
    if count < PARALLEL_THRESHOLD {
        1
    } else {
        available.clamp(1, MAX_WORKERS)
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

fn inspect_batch(git: &Git, oids: &[&str], profile: &Profile) -> Result<Vec<bool>, String> {
    let mut input = Vec::with_capacity(oids.len() * 65);
    for oid in oids {
        input.extend_from_slice(oid.as_bytes());
        input.push(b'\n');
    }
    let mut command = git.command();
    // Temporary signatures may live beyond MAX_PATH on Windows.
    #[cfg(windows)]
    command.args(["-c", "core.longpaths=true"]);
    let allowed;
    // Git infers signature type from the object, even with gpg.format set.
    // A different format cannot match and must not select a repository tool.
    command.args(["-c", "gpg.x509.program="]);
    let mut set_path = |prefix: &str, path: &std::path::Path| {
        let mut assignment = OsString::from(prefix);
        assignment.push(path);
        command.arg("-c").arg(assignment);
    };
    let format = match &profile.signer {
        Signer::OpenPgp(program) => {
            set_path("gpg.program=", program);
            set_path("gpg.openpgp.program=", program);
            command.args(["-c", "gpg.format=openpgp", "-c", "gpg.ssh.program="]);
            "--format=%H%x00%G?%x00%GP"
        }
        Signer::Ssh(key) => {
            allowed = key.allowed_signers()?;
            set_path("gpg.ssh.allowedSignersFile=", &allowed.0);
            set_path("gpg.ssh.program=", crate::ssh::keygen()?);
            command.args(["-c", "gpg.format=ssh", "-c", "gpg.openpgp.program="]);
            "--format=%H%x00%G?%x00%GF"
        }
    };
    command.args([
        "show",
        "--no-patch",
        "--no-show-signature",
        "--no-notes",
        "--no-decorate",
        "--no-color",
        "--encoding=UTF-8",
        format,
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
    parse_batch(&output.stdout, oids, &profile.fingerprint)
}

// Git emits a commit once even when requested repeatedly. Rewrites can legitimately
// converge on one object, so retain a mapping instead of rejecting repeated IDs.
fn unique_requests<'a>(oids: &[&'a str]) -> Result<(Vec<&'a str>, Vec<usize>), String> {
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
        let index = *indices.entry(canonical).or_insert(next);
        if index == next {
            unique.push(oid);
        }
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
        assert_eq!(worker_count(31, 8), 1);
        assert_eq!(worker_count(32, 0), 1);
        assert_eq!(worker_count(128, 1), 1);
        assert_eq!(worker_count(128, 2), 2);
        assert_eq!(worker_count(128, 128), 4);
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
        assert!(unique_requests(&["HEAD"]).is_err());
        assert!(unique_requests(&["--all"]).is_err());
    }

    #[test]
    fn empty_verification_does_not_spawn_a_process() {
        let git = Git {
            program: "nonexistent-git-for-empty-verification".into(),
            repository: None,
        };
        let profile = Profile {
            name: "Probe".into(),
            email: "probe@example.test".into(),
            fingerprint: FINGERPRINT.into(),
            match_field: MatchField::Author,
            signer: Signer::OpenPgp("nonexistent-gpg-for-empty-verification".into()),
        };
        assert_eq!(git.signatures_match_profile(&[], &profile).unwrap(), []);
    }
}
