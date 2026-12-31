//! Replay independent path changes in memory. No index, checkout, worktree
//! filters or temporary Git objects are involved in a structural preview.
use super::{BatchCatFile, CommitWriter, validate_oid};
use crate::crypto::{git_object_id, hex};
use crate::profile::decode_hex;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Directory,
    File,
    Executable,
    Link,
    Submodule,
}

impl Mode {
    fn parse(mode: &[u8]) -> Option<Self> {
        Some(match mode {
            b"40000" => Self::Directory,
            b"100644" => Self::File,
            b"100755" => Self::Executable,
            b"120000" => Self::Link,
            b"160000" => Self::Submodule,
            _ => return None,
        })
    }

    const fn as_bytes(self) -> &'static [u8] {
        match self {
            Self::Directory => b"40000",
            Self::File => b"100644",
            Self::Executable => b"100755",
            Self::Link => b"120000",
            Self::Submodule => b"160000",
        }
    }
}

/// One tree entry, borrowed from the bytes of its tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Entry<'t> {
    name: &'t [u8],
    mode: Mode,
    oid: &'t [u8],
}

impl Entry<'_> {
    fn directory(&self) -> bool {
        self.mode == Mode::Directory
    }

    // Git sorts directory names as though followed by a slash.
    fn order(&self, other: &Entry<'_>) -> Ordering {
        fn last(entry: &Entry<'_>) -> u8 {
            if entry.directory() { b'/' } else { 0 }
        }
        let shared = self.name.len().min(other.name.len());
        self.name[..shared]
            .cmp(&other.name[..shared])
            .then_with(|| {
                let next = |entry: &Entry<'_>| {
                    let byte = entry.name.get(shared).copied();
                    byte.unwrap_or_else(|| last(entry))
                };
                next(self).cmp(&next(other))
            })
    }
}

#[derive(Clone, Copy, Debug)]
struct Position {
    start: usize,
    end: usize,
    mode: Mode,
}

/// A validated tree in Git's order. Entries index the object's own bytes, so
/// neither parsing nor merging allocates per entry.
#[derive(Debug, Default)]
struct Tree {
    bytes: Vec<u8>,
    entries: Vec<Position>,
    oid_bytes: usize,
}

impl Tree {
    fn new(oid_bytes: usize) -> Self {
        Self {
            oid_bytes,
            ..Self::default()
        }
    }

    fn parse(bytes: Vec<u8>, oid_len: usize) -> Result<Self, String> {
        if !matches!(oid_len, 40 | 64) {
            return Err("Unsupported tree object format.".into());
        }
        let invalid = "Could not parse a tree entry.";
        let duplicate = "The tree contains a malformed or duplicate path.";
        let mut tree = Self::new(oid_len / 2);
        let mut start = 0;
        while start != bytes.len() {
            let rest = &bytes[start..];
            let space = rest.iter().position(|&b| b == b' ').ok_or(invalid)?;
            let mode = Mode::parse(&rest[..space])
                .ok_or("This tree has unsupported modes or object types.")?;
            let name = &rest[space + 1..];
            let name = &name[..name.iter().position(|&b| b == 0).ok_or(invalid)?];
            let end = start + space + name.len() + 2 + tree.oid_bytes;
            if end > bytes.len() {
                return Err(invalid.into());
            }
            if name.is_empty() || name.contains(&b'/') {
                return Err(duplicate.into());
            }
            tree.entries.push(Position { start, end, mode });
            start = end;
        }
        tree.bytes = bytes;
        let sorted = tree
            .iter()
            .zip(tree.iter().skip(1))
            .all(|(a, b)| a.order(&b) == Ordering::Less);
        if !sorted {
            // Rebuilt trees always use Git's order, even if this one did not.
            let mut entries: Vec<_> = tree.iter().collect();
            entries.sort_by(Entry::order);
            tree = Self::from_entries(entries, tree.oid_bytes);
        }
        if tree.has_duplicate() {
            return Err(duplicate.into());
        }
        Ok(tree)
    }

    fn from_entries<'t>(entries: impl IntoIterator<Item = Entry<'t>>, oid_bytes: usize) -> Self {
        let mut tree = Self::new(oid_bytes);
        for entry in entries {
            tree.push(entry);
        }
        tree
    }

    fn push(&mut self, entry: Entry<'_>) {
        let start = self.bytes.len();
        for part in [entry.mode.as_bytes(), b" ", entry.name, b"\0", entry.oid] {
            self.bytes.extend_from_slice(part);
        }
        self.entries.push(Position {
            start,
            end: self.bytes.len(),
            mode: entry.mode,
        });
    }

    fn at(&self, position: &Position) -> Entry<'_> {
        let Position { start, end, mode } = *position;
        let oid = end - self.oid_bytes;
        Entry {
            name: &self.bytes[start + mode.as_bytes().len() + 1..oid - 1],
            mode,
            oid: &self.bytes[oid..end],
        }
    }

    fn iter(&self) -> impl Iterator<Item = Entry<'_>> {
        self.entries.iter().map(|position| self.at(position))
    }

    // Equal names are adjacent, except that names such as "a.txt" sort
    // between a file "a" and a directory "a".
    fn has_duplicate(&self) -> bool {
        self.iter().enumerate().any(|(index, entry)| {
            self.entries[..index]
                .iter()
                .rev()
                .map(|earlier| self.at(earlier).name)
                .take_while(|name| name.starts_with(entry.name))
                .any(|name| name == entry.name)
        })
    }

    // A name occurs at most once, as either a directory or something else.
    fn find(&self, name: &[u8]) -> Option<usize> {
        [Mode::File, Mode::Directory].into_iter().find_map(|mode| {
            let wanted = Entry {
                name,
                mode,
                oid: &[],
            };
            self.entries
                .binary_search_by(|position| self.at(position).order(&wanted))
                .ok()
        })
    }
}

/// Both sides of one changed name.
struct Change<'t> {
    name: &'t [u8],
    source: Option<Entry<'t>>,
    target: Option<Entry<'t>>,
}

// Walk both trees once. Return the differences in plain name order.
fn changes<'t>(old: &'t Tree, new: &'t Tree) -> Vec<Change<'t>> {
    let mut found: Vec<Change<'t>> = Vec::new();
    let (mut left, mut right) = (old.iter().peekable(), new.iter().peekable());
    loop {
        let order = match (left.peek(), right.peek()) {
            (Some(a), Some(b)) => a.order(b),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => break,
        };
        let source = order.is_le().then(|| left.next()).flatten();
        let target = order.is_ge().then(|| right.next()).flatten();
        if let (true, Some(entry)) = (source != target, source.or(target)) {
            found.push(Change {
                name: entry.name,
                source,
                target,
            });
        }
    }
    found.sort_by_key(|change| change.name);
    // A file replaced by a directory of the same name sorts apart from it in
    // each tree, but it is a single change.
    found.dedup_by(|next, change| {
        let same = next.name == change.name;
        if same {
            change.source = change.source.or(next.source);
            change.target = change.target.or(next.target);
        }
        same
    });
    found
}

type Id = [u8; 32];

pub(crate) type PendingTrees = Vec<(String, Vec<u8>)>;

pub(crate) struct TreeBuilder<'a> {
    batch: &'a mut BatchCatFile,
    oid_len: usize,
    // SHA-1 IDs are padded with zeros.
    cache: HashMap<Id, Arc<Tree>>,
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

fn pad(oid: &[u8]) -> Id {
    let mut id = [0; 32];
    id[..oid.len()].copy_from_slice(oid);
    id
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

    fn id(&self, tree: &str) -> Result<Id, String> {
        validate_oid(tree)?;
        if tree.len() != self.oid_len {
            return Err("Inconsistent tree object format.".into());
        }
        Ok(pad(&decode_hex(tree, "tree object ID")?))
    }

    fn hex(&self, id: &Id) -> String {
        hex(&id[..self.oid_len / 2])
    }

    fn account(&mut self, bytes: usize) -> Result<(), String> {
        self.bytes = self.bytes.saturating_add(bytes);
        if self.bytes > 32 * 1024 * 1024 || self.cache.len() > 2048 {
            return Err("This directory set is too large for a single structural edit. Select a smaller range.".into());
        }
        Ok(())
    }

    fn tree(&mut self, id: Option<Id>) -> Result<Arc<Tree>, String> {
        let Some(id) = id else {
            return Ok(Arc::default());
        };
        if let Some(tree) = self.cache.get(&id) {
            return Ok(tree.clone());
        }
        let oid = self.hex(&id);
        let output = self.batch.read_object(&oid, "tree", 16 * 1024 * 1024)?;
        self.account(output.len())?;
        let tree = Arc::new(Tree::parse(output, self.oid_len)?);
        self.cache.insert(id, tree.clone());
        Ok(tree)
    }

    fn build(&mut self, tree: Tree) -> Result<Id, String> {
        self.account(tree.bytes.len())?;
        let oid = git_object_id(b"tree", &tree.bytes, self.oid_len == 64);
        let id = self.id(&oid)?;
        if !self.cache.contains_key(&id) {
            self.pending.push((oid, tree.bytes.clone()));
            self.cache.insert(id, Arc::new(tree));
        }
        Ok(id)
    }

    pub fn replay(
        &mut self,
        before: Option<&str>,
        after: &str,
        onto: Option<&str>,
        paths: Option<&BTreeSet<Vec<u8>>>,
    ) -> Result<String, String> {
        let mut matched = BTreeSet::new();
        let ids = [
            before.map(|tree| self.id(tree)).transpose()?,
            Some(self.id(after)?),
            onto.map(|tree| self.id(tree)).transpose()?,
        ];
        let tree = self.directory(ids, &[], paths, &mut matched)?;
        if paths.is_some_and(|wanted| wanted != &matched) {
            return Err(
                "Some selected paths have no independent change in this commit. Refresh the diff."
                    .into(),
            );
        }
        tree.map(|id| self.hex(&id))
            .ok_or_else(|| "Could not reconstruct the root tree.".into())
    }

    fn directory(
        &mut self,
        ids: [Option<Id>; 3],
        prefix: &[u8],
        paths: Option<&BTreeSet<Vec<u8>>>,
        matched: &mut BTreeSet<Vec<u8>>,
    ) -> Result<Option<Id>, String> {
        if prefix.iter().filter(|byte| **byte == b'/').count() > 96 {
            return Err("This directory is too deeply nested for structural editing.".into());
        }
        let [before, after, onto] = ids;
        let old = self.tree(before)?;
        let new = self.tree(after)?;
        let current = self.tree(onto)?;
        let mut removed = Vec::new();
        let mut added: Vec<(&[u8], Mode, Id)> = Vec::new();
        for Change {
            name,
            source,
            target,
        } in changes(&old, &new)
        {
            let position = current.find(name);
            let actual = position.map(|index| current.at(&current.entries[index]));
            let mut full = prefix.to_vec();
            full.extend_from_slice(name);
            let conflict = || {
                format!(
                    "Conflicting changes at {}. Keep these commits in their original order or split the overlapping work.",
                    String::from_utf8_lossy(&full)
                )
            };
            let is_directory = |entry: Option<Entry<'_>>| entry.is_some_and(|e| e.directory());
            let directories = [source, target]
                .into_iter()
                .flatten()
                .all(|entry| entry.directory());
            let replacement = if directories && (paths.is_some() || actual != source) {
                if actual.is_some_and(|value| !value.directory()) {
                    return Err(conflict());
                }
                let mut child = full.clone();
                child.push(b'/');
                if paths.is_some_and(|wanted| !wanted.iter().any(|path| path.starts_with(&child))) {
                    continue;
                }
                let next = [source, target, actual].map(|entry| entry.map(|item| pad(item.oid)));
                self.directory(next, &child, paths, matched)?
                    .map(|id| (Mode::Directory, id))
            } else {
                if let Some(wanted) = paths {
                    if !wanted.contains(&full) {
                        continue;
                    }
                    if is_directory(source) || is_directory(target) {
                        return Err("A file-to-directory change must stay in one commit.".into());
                    }
                    matched.insert(full.clone());
                }
                if actual != source {
                    return Err(conflict());
                }
                target.map(|entry| (entry.mode, pad(entry.oid)))
            };
            if replacement == actual.map(|entry| (entry.mode, pad(entry.oid))) {
                continue;
            }
            removed.extend(position);
            added.extend(replacement.map(|(mode, id)| (name, mode, id)));
        }
        if removed.len() == current.entries.len() && added.is_empty() && !prefix.is_empty() {
            return Ok(None);
        }
        if removed.is_empty() && added.is_empty() && onto.is_some() {
            return Ok(onto);
        }
        let added = added.iter().map(|(name, mode, id)| Entry {
            name,
            mode: *mode,
            oid: &id[..self.oid_len / 2],
        });
        let merged = merge(&current, removed, added.collect(), self.oid_len / 2);
        self.build(merged).map(Some)
    }
}

// Copy the surviving entries and place the new ones in Git's order.
fn merge(
    current: &Tree,
    mut removed: Vec<usize>,
    mut added: Vec<Entry<'_>>,
    oid_bytes: usize,
) -> Tree {
    removed.sort_unstable();
    added.sort_unstable_by(Entry::order);
    let mut merged = Tree::new(oid_bytes);
    merged.bytes.reserve(current.bytes.len());
    merged
        .entries
        .reserve(current.entries.len() + added.len() - removed.len());
    let mut removed = removed.into_iter().peekable();
    let mut added = added.into_iter().peekable();
    for (index, entry) in current.iter().enumerate() {
        if removed.next_if_eq(&index).is_some() {
            continue;
        }
        while let Some(next) = added.next_if(|next| next.order(&entry) == Ordering::Less) {
            merged.push(next);
        }
        merged.push(entry);
    }
    added.for_each(|entry| merged.push(entry));
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(mode: &str, name: &[u8], oid: &[u8]) -> Vec<u8> {
        [mode.as_bytes(), b" ", name, b"\0", oid].concat()
    }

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
            let tree = Tree::parse(bytes.clone(), width).unwrap();
            assert_eq!(tree.entries.len(), 5);
            // Unchanged entries keep their exact bytes.
            assert_eq!(tree.bytes, bytes);
            assert_eq!(Tree::from_entries(tree.iter(), width / 2).bytes, bytes);
            let link = tree.at(&tree.entries[tree.find(b" \t\n\xff3").unwrap()]);
            assert_eq!(link.mode, Mode::Link);
            assert_eq!(link.oid, vec![3; width / 2]);
            assert!(Tree::parse(bytes[..bytes.len() - 1].to_vec(), width).is_err());
            bytes.push(0);
            assert!(Tree::parse(bytes, width).is_err());
            assert!(Tree::parse(Vec::new(), width).unwrap().entries.is_empty());
        }
        assert!(Tree::parse(Vec::new(), 41).is_err());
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
            assert!(Tree::parse(bytes, 40).is_err(), "{header:?}");
        }
        let mut bytes = b"100644 a\0".to_vec();
        bytes.extend([42; 20]);
        bytes.extend_from_within(..);
        assert!(Tree::parse(bytes, 40).is_err());

        // The other names sort between the file and the directory.
        let id = [7; 20];
        let separated = [
            entry("100644", b"a", &id),
            entry("100644", b"a-", &id),
            entry("40000", b"a.d", &id),
            entry("40000", b"a", &id),
        ];
        assert!(Tree::parse(separated.concat(), 40).is_err());
        assert!(Tree::parse(separated[1..].concat(), 40).is_ok());
    }

    #[test]
    fn unsorted_trees_are_normalized_to_gits_order() {
        let id = [9; 20];
        let sorted = [
            entry("100644", b"a", &id),
            entry("100644", b"a.b", &id),
            entry("40000", b"b", &id),
            entry("100755", b"b0", &id),
        ];
        let expected = sorted.concat();
        let mut reversed = sorted.to_vec();
        reversed.reverse();
        assert_eq!(Tree::parse(reversed.concat(), 40).unwrap().bytes, expected);
        assert_eq!(Tree::parse(expected.clone(), 40).unwrap().bytes, expected);
    }

    #[test]
    fn differences_pair_a_file_with_the_directory_that_replaces_it() {
        let (one, two) = ([1; 20], [2; 20]);
        let old = [
            entry("100644", b"a", &one),
            entry("100644", b"a.b", &one),
            entry("100644", b"gone", &one),
            entry("100644", b"same", &one),
        ];
        let new = [
            entry("100644", b"a.b", &two),
            entry("40000", b"a", &two),
            entry("100755", b"new", &one),
            entry("100644", b"same", &one),
        ];
        let old = Tree::parse(old.concat(), 40).unwrap();
        let new = Tree::parse(new.concat(), 40).unwrap();
        let modes = |entry: Option<Entry<'_>>| entry.map(|entry| entry.mode);
        let found: Vec<_> = changes(&old, &new)
            .into_iter()
            .map(|change| (change.name, modes(change.source), modes(change.target)))
            .collect();
        assert_eq!(
            found,
            [
                (&b"a"[..], Some(Mode::File), Some(Mode::Directory)),
                (b"a.b", Some(Mode::File), Some(Mode::File)),
                (b"gone", Some(Mode::File), None),
                (b"new", None, Some(Mode::Executable)),
            ]
        );
    }

    #[test]
    fn merging_places_replacements_in_gits_order() {
        for width in [20, 32] {
            let id = vec![5; width];
            let current = [
                entry("100644", b"a", &id),
                entry("100644", b"a.b", &id),
                entry("100644", b"z", &id),
            ];
            let current = Tree::parse(current.concat(), width * 2).unwrap();
            let added = |mode, name| Entry {
                name,
                mode,
                oid: &id,
            };
            let merged = merge(
                &current,
                vec![2, 0],
                vec![added(Mode::Link, b"zz"), added(Mode::Directory, b"a")],
                width,
            );
            let expected = [
                entry("100644", b"a.b", &id),
                entry("40000", b"a", &id),
                entry("120000", b"zz", &id),
            ];
            assert_eq!(merged.bytes, expected.concat());
            assert!(
                merge(&current, vec![0, 1, 2], vec![], width)
                    .bytes
                    .is_empty()
            );
        }
    }
}
