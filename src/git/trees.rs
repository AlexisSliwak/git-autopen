//! Replay independent path changes in memory. No index, checkout, worktree
//! filters or temporary Git objects are involved in a structural preview.
use super::{BatchCatFile, CommitWriter, validate_oid};
use crate::crypto::{git_object_id, hex};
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
    batch: &'a mut BatchCatFile,
    oid_len: usize,
    cache: HashMap<String, Arc<Entries>>,
    pub pending: PendingTrees,
    bytes: usize,
}

impl CommitWriter<'_> {
    pub(crate) fn write_trees(&mut self, trees: PendingTrees) -> Result<(), String> {
        for (id, bytes) in trees {
            if self.write_tree(&bytes)? != id {
                return Err("A reconstructed tree changed after review.".into());
            }
        }
        Ok(())
    }
}

fn parse_tree(mut bytes: &[u8], oid_len: usize) -> Result<Entries, String> {
    if !matches!(oid_len, 40 | 64) {
        return Err("Unsupported tree object format.".into());
    }
    let mut entries = Entries::new();
    while !bytes.is_empty() {
        let invalid = "Could not parse a tree entry.";
        let space = bytes.iter().position(|&b| b == b' ').ok_or(invalid)?;
        let mode = std::str::from_utf8(&bytes[..space]).map_err(|_| invalid)?;
        if !matches!(mode, "40000" | "100644" | "100755" | "120000" | "160000") {
            return Err("This tree has unsupported modes or object types.".into());
        }
        bytes = &bytes[space + 1..];
        let end = bytes.iter().position(|&b| b == 0).ok_or(invalid)?;
        let name = &bytes[..end];
        let (raw, rest) = bytes[end + 1..]
            .split_at_checked(oid_len / 2)
            .ok_or(invalid)?;
        if name.is_empty()
            || name.contains(&b'/')
            || entries
                .insert(
                    name.to_vec(),
                    Entry {
                        mode: mode.into(),
                        oid: hex(raw),
                    },
                )
                .is_some()
        {
            return Err("The tree contains a malformed or duplicate path.".into());
        }
        bytes = rest;
    }
    Ok(entries)
}

impl<'a> TreeBuilder<'a> {
    pub fn new(batch: &'a mut BatchCatFile, oid_len: usize) -> Self {
        Self {
            batch,
            oid_len,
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
        if tree.len() != self.oid_len {
            return Err("Inconsistent tree object format.".into());
        }
        let output = self.batch.read_object(tree, "tree", 16 * 1024 * 1024)?;
        self.account(output.len())?;
        let entries = parse_tree(&output, self.oid_len)?;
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
        let oid = git_object_id(b"tree", &bytes, self.oid_len == 64);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_trees_preserve_names_and_consume_exact_object_widths() {
        for width in [40, 64] {
            let mut bytes = Vec::new();
            for (i, mode) in ["40000", "100644", "100755", "120000", "160000"]
                .iter()
                .enumerate()
            {
                bytes.extend_from_slice(mode.as_bytes());
                bytes.extend_from_slice(&[b' ', b' ', b'\t', b'\n', 0xff, b'0' + i as u8, 0]);
                bytes.extend(vec![i as u8; width / 2]);
            }
            let entries = parse_tree(&bytes, width).unwrap();
            assert_eq!(entries.len(), 5);
            let link = &entries[b" \t\n\xff3".as_slice()];
            assert_eq!(link.mode, "120000");
            assert_eq!(link.oid, "03".repeat(width / 2));
            assert!(parse_tree(&bytes[..bytes.len() - 1], width).is_err());
            bytes.push(0);
            assert!(parse_tree(&bytes, width).is_err());
            assert!(parse_tree(&[], width).unwrap().is_empty());
        }
    }

    #[test]
    fn reject_invalid_modes_names_and_duplicates() {
        for header in [
            "100644 \0",
            "100644 a/b\0",
            "040000 x\0",
            "100664 x\0",
            "100644 x",
            "100644\0",
        ] {
            let mut bytes = header.as_bytes().to_vec();
            bytes.extend([42; 20]);
            assert!(parse_tree(&bytes, 40).is_err(), "{header:?}");
        }
        let mut bytes = b"100644 a\0".to_vec();
        bytes.extend([42; 20]);
        bytes.extend_from_within(..);
        assert!(parse_tree(&bytes, 40).is_err());
    }
}
