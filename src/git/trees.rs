//! Replay independent path changes in memory. No index, checkout, worktree
//! filters or temporary Git objects are involved in a structural preview.
use super::{Git, parse_oid_output, validate_oid};
use crate::process::{bounded_output, check_status};
use crate::profile::decode_hex;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

#[derive(Clone, PartialEq, Eq)]
struct Entry {
    mode: String,
    oid: String,
}

impl Entry {
    fn directory(&self) -> bool {
        self.mode == "40000"
    }
}

type Entries = BTreeMap<Vec<u8>, Entry>;
pub(crate) type PendingTrees = Vec<(String, Vec<u8>)>;

pub(crate) struct TreeBuilder<'a> {
    git: &'a Git,
    cache: HashMap<String, Arc<Entries>>,
    pub pending: PendingTrees,
    bytes: usize,
}

impl Git {
    fn tree_id(&self, bytes: &[u8], write: bool) -> Result<String, String> {
        let args = if write {
            &["hash-object", "-t", "tree", "-w", "--stdin"][..]
        } else {
            &["hash-object", "-t", "tree", "--stdin"][..]
        };
        let output = self.capture_with_input(args, bytes)?;
        check_status(&output, "Could not validate a reconstructed tree")?;
        parse_oid_output(output.stdout)
    }

    pub(crate) fn store_trees(&self, trees: PendingTrees) -> Result<(), String> {
        for (id, bytes) in trees {
            if self.tree_id(&bytes, true)? != id {
                return Err("A reconstructed tree changed after review.".into());
            }
        }
        Ok(())
    }
}

impl<'a> TreeBuilder<'a> {
    pub fn new(git: &'a Git) -> Self {
        Self {
            git,
            cache: HashMap::new(),
            pending: Vec::new(),
            bytes: 0,
        }
    }

    fn account(&mut self, bytes: usize) -> Result<(), String> {
        self.bytes = self.bytes.saturating_add(bytes);
        if self.bytes > 32 * 1024 * 1024 || self.cache.len() > 2048 {
            return Err("This directory set is too large for a single structural edit. Select a smaller range.".into());
        }
        Ok(())
    }

    fn entries(&mut self, tree: Option<&str>) -> Result<Arc<Entries>, String> {
        let Some(tree) = tree else {
            return Ok(Arc::default());
        };
        if let Some(entries) = self.cache.get(tree) {
            return Ok(entries.clone());
        }
        validate_oid(tree)?;
        let (output, clipped) = bounded_output(
            self.git
                .command()
                .args(["ls-tree", "--full-tree", "-z", tree]),
            16 * 1024 * 1024,
            "Cannot read the local tree",
        )?;
        if clipped {
            return Err("This directory is too large to safely rebuild.".into());
        }
        self.account(output.len())?;
        let mut entries = Entries::new();
        for record in output
            .split(|byte| *byte == 0)
            .filter(|line| !line.is_empty())
        {
            let invalid = "Could not parse a tree entry.";
            let tab = record
                .iter()
                .position(|byte| *byte == b'\t')
                .ok_or(invalid)?;
            let mut fields = std::str::from_utf8(&record[..tab])
                .map_err(|_| invalid)?
                .split(' ');
            let mode = fields.next().ok_or(invalid)?.trim_start_matches('0');
            let kind = fields.next().ok_or(invalid)?;
            let oid = fields.next().ok_or(invalid)?;
            validate_oid(oid)?;
            if fields.next().is_some()
                || oid.len() != tree.len()
                || !matches!(
                    (mode, kind),
                    ("40000", "tree")
                        | ("100644" | "100755" | "120000", "blob")
                        | ("160000", "commit")
                )
            {
                return Err("This tree has unsupported modes or object types.".into());
            }
            let name = &record[tab + 1..];
            if name.is_empty()
                || name.contains(&b'/')
                || entries
                    .insert(
                        name.to_vec(),
                        Entry {
                            mode: mode.into(),
                            oid: oid.into(),
                        },
                    )
                    .is_some()
            {
                return Err("The tree contains a malformed or duplicate path.".into());
            }
        }
        let value = Arc::new(entries);
        self.cache.insert(tree.into(), value.clone());
        Ok(value)
    }

    fn build(&mut self, entries: Entries) -> Result<String, String> {
        // Git sorts directory names as though followed by a slash.
        let mut sorted: Vec<_> = entries.iter().collect();
        sorted.sort_by_cached_key(|(name, entry)| {
            let mut key = name.to_vec();
            key.push(if entry.directory() { b'/' } else { 0 });
            key
        });
        let mut bytes = Vec::new();
        for (name, entry) in sorted {
            bytes.extend_from_slice(entry.mode.as_bytes());
            bytes.push(b' ');
            bytes.extend_from_slice(name);
            bytes.push(0);
            bytes.extend(decode_hex(&entry.oid, "tree object ID")?);
        }
        self.account(bytes.len())?;
        let oid = self.git.tree_id(&bytes, false)?;
        if !self.cache.contains_key(&oid) {
            self.pending.push((oid.clone(), bytes));
            self.cache.insert(oid.clone(), Arc::new(entries));
        }
        Ok(oid)
    }

    pub fn replay(
        &mut self,
        before: Option<&str>,
        after: &str,
        onto: Option<&str>,
        paths: Option<&BTreeSet<Vec<u8>>>,
    ) -> Result<String, String> {
        let mut matched = BTreeSet::new();
        let tree = self.directory([before, Some(after), onto], &[], paths, &mut matched)?;
        if paths.is_some_and(|wanted| wanted != &matched) {
            return Err(
                "Some selected paths have no independent change in this commit. Refresh the diff."
                    .into(),
            );
        }
        tree.ok_or_else(|| "Could not reconstruct the root tree.".into())
    }

    fn directory(
        &mut self,
        ids: [Option<&str>; 3],
        prefix: &[u8],
        paths: Option<&BTreeSet<Vec<u8>>>,
        matched: &mut BTreeSet<Vec<u8>>,
    ) -> Result<Option<String>, String> {
        if prefix.iter().filter(|byte| **byte == b'/').count() > 96 {
            return Err("This directory is too deeply nested for structural editing.".into());
        }
        let [before, after, onto] = ids;
        let old = self.entries(before)?;
        let new = self.entries(after)?;
        let current = self.entries(onto)?;
        let mut result = current.as_ref().clone();
        let keys: BTreeSet<_> = old.keys().chain(new.keys()).collect();
        for name in keys {
            let (source, target, actual) = (old.get(name), new.get(name), current.get(name));
            if source == target {
                continue;
            }
            let mut full = prefix.to_vec();
            full.extend_from_slice(name);
            let conflict = || {
                format!(
                    "Conflicting changes at {}. Keep these commits in their original order or split the overlapping work.",
                    String::from_utf8_lossy(&full)
                )
            };
            let directories = (source.is_some_and(Entry::directory)
                || target.is_some_and(Entry::directory))
                && [source, target].into_iter().flatten().all(Entry::directory);
            let replacement = if directories && (paths.is_some() || actual != source) {
                if actual.is_some_and(|value| !value.directory()) {
                    return Err(conflict());
                }
                let mut child = full.clone();
                child.push(b'/');
                if paths.is_some_and(|wanted| !wanted.iter().any(|path| path.starts_with(&child))) {
                    continue;
                }
                let next =
                    [source, target, actual].map(|entry| entry.map(|item| item.oid.as_str()));
                self.directory(next, &child, paths, matched)?
                    .map(|oid| Entry {
                        mode: "40000".into(),
                        oid,
                    })
            } else {
                if let Some(wanted) = paths {
                    if !wanted.contains(&full) {
                        continue;
                    }
                    if source.is_some_and(Entry::directory) || target.is_some_and(Entry::directory)
                    {
                        return Err("A file-to-directory change must stay in one commit.".into());
                    }
                    matched.insert(full.clone());
                }
                if actual != source {
                    return Err(conflict());
                }
                target.cloned()
            };
            match replacement {
                Some(entry) => {
                    result.insert(name.clone(), entry);
                }
                None => {
                    result.remove(name);
                }
            }
        }
        if result.is_empty() && !prefix.is_empty() {
            return Ok(None);
        }
        if result == *current && onto.is_some() {
            return Ok(onto.map(str::to_owned));
        }
        self.build(result).map(Some)
    }
}
