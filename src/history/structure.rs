//! A structural edit replaces one contiguous, unsigned, linear interval.
//! The full branch walk also proves that no intermediate member has another
//! child. Other branches and tags continue pointing at their original objects.
use super::commit::{self, Changes, MessageChange};
use crate::git::{BatchCatFile, Git, PendingTrees, TreeBuilder};
use std::collections::{BTreeSet, HashMap, HashSet};

pub(super) enum Operation {
    Edit,
    Squash(String),
    Fixup,
    DropEmpty,
    Reorder,
    Split {
        message: String,
        paths: BTreeSet<Vec<u8>>,
    },
}

impl Operation {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Edit => "edit",
            Self::Squash(_) => "squash",
            Self::Fixup => "fixup",
            Self::DropEmpty => "drop",
            Self::Reorder => "reorder",
            Self::Split { .. } => "split",
        }
    }
}

pub(super) struct Group {
    pub chain: Vec<String>,
    pub parent: Option<String>,
    pub steps: Vec<(String, Changes)>,
    pub trees: PendingTrees,
}

struct Member {
    parent: Option<String>,
    tree: String,
    message: String,
}

pub(super) fn prepare(
    git: &Git,
    operation: &Operation,
    ids: &[String],
) -> Result<Option<Group>, String> {
    if matches!(operation, Operation::Edit) {
        return Ok(None);
    }
    let count = ids.len();
    if count == 0 || count > BatchCatFile::MAX_REQUESTS {
        return Err("Choose 1 to 128 commits for a structural change.".into());
    }
    match operation {
        Operation::Split { .. } if count != 1 => {
            return Err("Choose a single commit to split.".into());
        }
        Operation::Squash(_) | Operation::Fixup | Operation::Reorder if count < 2 => {
            return Err("Choose at least two consecutive commits.".into());
        }
        _ => {}
    }
    let mut batch = git.cat_file_batch()?;
    batch.queue_commits(&ids.iter().map(String::as_str).collect::<Vec<_>>())?;
    let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
    let mut children = HashMap::new();
    let mut records = HashMap::new();
    let mut first = None;
    let mut message_bytes = 0usize;
    let linear =
        "Select consecutive commits on one line of history, without merges, gaps or forks.";
    for oid in ids {
        let (raw, truncated) = batch.read_prefix(oid, 4 * 1024 * 1024)?;
        if truncated {
            return Err("A commit is too large to combine or split safely.".into());
        }
        let metadata = commit::inspect(&raw, None)?;
        if metadata.has_signature || !metadata.mergetag_targets.is_empty() {
            return Err(format!(
                "Commit {} carries a signature or merge tag. Structural edits require unsigned commits.",
                super::abbreviate(oid)
            ));
        }
        if metadata.parents.len() > 1 {
            return Err(linear.into());
        }
        if matches!(
            operation,
            Operation::Squash(_) | Operation::Fixup | Operation::DropEmpty
        ) {
            commit::ensure_plain_commit(&raw)?;
        }
        let parent = metadata.parents.into_iter().next();
        if let Some(previous) = parent.as_ref().filter(|id| selected.contains(id.as_str())) {
            if children.insert(previous.clone(), oid.clone()).is_some() {
                return Err(linear.into());
            }
        } else if first.replace(oid.clone()).is_some() {
            return Err(linear.into());
        }
        let message = if matches!(operation, Operation::Squash(_)) {
            let text = commit::message_text(&raw)?;
            message_bytes += text.len();
            if message_bytes > 4 * 1024 * 1024 {
                return Err("The combined message exceeds 4 MiB.".into());
            }
            text.trim_end_matches(['\n', '\r']).to_owned()
        } else {
            String::new()
        };
        records.insert(
            oid.clone(),
            Member {
                parent,
                tree: commit::tree(&raw)?,
                message,
            },
        );
    }
    let first = first.ok_or(linear)?;
    let mut chain = vec![first.clone()];
    let mut last = first.clone();
    while let Some(child) = children.remove(&last) {
        chain.push(child.clone());
        last = child;
    }
    if chain.len() != ids.len() {
        return Err(linear.into());
    }
    let parent = records[&first].parent.clone();
    let base = if let Some(parent) = &parent {
        Some(commit::tree(batch.read_commit_headers(parent)?)?)
    } else {
        None
    };
    let final_tree = &records[&last].tree;
    let mut builder = TreeBuilder::new(&mut batch, final_tree.len());
    let mut steps = Vec::new();
    match operation {
        Operation::Squash(_) | Operation::Fixup => {
            let message = if let Operation::Squash(custom) = operation {
                let text = if custom.is_empty() {
                    chain
                        .iter()
                        .map(|id| records[id].message.as_str())
                        .collect::<Vec<_>>()
                        .join("\n\n")
                } else {
                    custom.clone()
                };
                if text.trim().is_empty() {
                    return Err("Enter a message for the combined commit.".into());
                }
                MessageChange::Reword(text)
            } else {
                MessageChange::Keep
            };
            steps.push((
                first,
                Changes {
                    message,
                    tree: Some(final_tree.clone()),
                    ..Changes::default()
                },
            ));
        }
        Operation::DropEmpty => {
            let tree = base.as_ref().ok_or("Cannot remove the root commit.")?;
            if records.values().any(|member| member.tree != *tree) {
                return Err(
                    "Only empty commits can be removed. Use squash or fixup to keep file changes."
                        .into(),
                );
            }
        }
        Operation::Split { message, paths } => {
            if paths.is_empty() || message.trim().is_empty() {
                return Err("Choose files and enter the first commit message.".into());
            }
            let partial =
                builder.replay(base.as_deref(), final_tree, base.as_deref(), Some(paths))?;
            if partial == *final_tree || Some(&partial) == base.as_ref() {
                return Err("Leave at least one changed file in each commit.".into());
            }
            steps.push((
                first.clone(),
                Changes {
                    message: MessageChange::Reword(message.clone()),
                    tree: Some(partial),
                    ..Changes::default()
                },
            ));
            steps.push((first, Changes::default()));
        }
        Operation::Reorder => {
            if ids == chain {
                return Err("Move a commit to change the order.".into());
            }
            let mut current = base.clone();
            for id in ids {
                let member = &records[id];
                let prior = member
                    .parent
                    .as_ref()
                    .and_then(|id| records.get(id))
                    .map(|item| item.tree.as_str())
                    .or(base.as_deref());
                let tree = builder.replay(prior, &member.tree, current.as_deref(), None)?;
                current = Some(tree.clone());
                steps.push((
                    id.clone(),
                    Changes {
                        tree: Some(tree),
                        ..Changes::default()
                    },
                ));
            }
            if current.as_ref() != Some(final_tree) {
                return Err("The proposed order would change the final file tree. Choose a different order.".into());
            }
        }
        Operation::Edit => return Err("Unexpected edit operation.".into()),
    }
    Ok(Some(Group {
        chain,
        parent,
        steps,
        trees: builder.pending,
    }))
}
