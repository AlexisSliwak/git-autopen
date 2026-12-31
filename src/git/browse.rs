//! Read-only, bounded history queries for the graph and inspector.
use super::{BatchCatFile, Git, parse_oid_output, validate_oid};
use crate::history::commit::display_fields;
use crate::process::{both, bounded_output, check_status};
use std::collections::BTreeSet;
use std::io::Read;

const PAGE: usize = 240;
const MAX_REFS: usize = 4 * 1024 * 1024;
const MAX_DIFF: usize = 2 * 1024 * 1024;

pub struct GraphQuery<'a> {
    pub scope: &'a str,
    pub order: &'a str,
    pub filter: &'a str,
    pub query: &'a str,
    pub offset: usize,
    pub snapshot: &'a str,
}

struct GraphState {
    tip: String,
    branch: String,
    shallow: String,
    bare: String,
    boundary_ids: String,
    snapshot: String,
    refs: Vec<u8>,
    before_additions: Option<String>,
}

struct Reference {
    name: String,
    oid: String,
    kind: &'static str,
}

impl Git {
    // A search may hide parents even in a complete repository. Identify
    // actual boundaries from Git's shared shallow file, including linked
    // worktrees. Deepening a clone must invalidate outstanding pages.
    fn shallow_boundaries(&self) -> Result<String, String> {
        let out = self.capture(&[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "shallow",
        ])?;
        check_status(&out, "Could not locate the shallow boundary list")?;
        let file = super::path_from_output(out.stdout)?;
        let mut text = String::new();
        std::fs::File::open(file)
            .and_then(|file| file.take(MAX_REFS as u64 + 1).read_to_string(&mut text))
            .map_err(|error| {
                format!("Could not read the shallow boundary list. Refresh history. {error}")
            })?;
        if text.len() > MAX_REFS || text.lines().any(|id| validate_oid(id).is_err()) {
            return Err("The shallow boundary list is too large or malformed.".into());
        }
        Ok(text)
    }

    fn ref_bytes(&self) -> Result<Vec<u8>, String> {
        let (bytes, clipped) = bounded_output(self.command().args([
            "for-each-ref", "--sort=refname", "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objecttype)%00%(*objectname)",
            "refs/heads/", "refs/remotes/", "refs/tags/", "refs/stash", "refs/git-autopen/backups/",
        ]), MAX_REFS, "Could not read branches and tags")?;
        if clipped {
            return Err("The reference list is too large to display safely.".into());
        }
        Ok(bytes)
    }

    fn refs(&self, bytes: &[u8]) -> Result<Vec<Reference>, String> {
        let mut refs = Vec::new();
        for record in bytes
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
        {
            let record = record.strip_suffix(b"\r").unwrap_or(record);
            let fields: Vec<_> = record.split(|byte| *byte == 0).collect();
            let [name, oid, kind, peeled_kind, peeled] = fields.as_slice() else {
                return Err("Git returned an incomplete reference.".into());
            };
            let name = String::from_utf8_lossy(name).into_owned();
            let object = std::str::from_utf8(oid).map_err(|_| "Invalid reference object ID")?;
            validate_oid(object)?;
            let oid = match (*kind, *peeled_kind) {
                (b"commit", _) => object.to_owned(),
                (b"tag", b"commit") => std::str::from_utf8(peeled)
                    .map_err(|_| "Invalid tag target")?
                    .to_owned(),
                (b"tag", b"tag") => {
                    let nested = self.capture(&[
                        "rev-parse",
                        "--verify",
                        "--quiet",
                        &format!("{object}^{{commit}}"),
                    ])?;
                    if nested.status.code() == Some(1) {
                        continue;
                    }
                    check_status(&nested, "Could not resolve a nested tag")?;
                    parse_oid_output(nested.stdout)?
                }
                _ => continue, // Tags may point to blobs or trees.
            };
            validate_oid(&oid)?;
            let kind = if name.starts_with("refs/heads/") {
                "branch"
            } else if name.starts_with("refs/remotes/") {
                "remote"
            } else if name.starts_with("refs/git-autopen/backups/") {
                "backup"
            } else if name == "refs/stash" {
                "stash"
            } else if *kind == b"tag" {
                "annotated"
            } else {
                "tag"
            };
            refs.push(Reference { name, oid, kind });
        }
        Ok(refs)
    }

    // Hash Git's exact ref bytes before peeling nested tags or walking commits.
    fn graph_state(&self, request: &GraphQuery<'_>, additions: &str) -> Result<GraphState, String> {
        if request.query.len() > 4096
            || request.query.contains(['\r', '\n', '\0'])
            || request.offset > i32::MAX as usize
            || (request.offset > 0 && request.snapshot.is_empty())
        {
            return Err("Invalid history page. Refresh the graph.".into());
        }
        let (refs, flags) = both(
            || self.ref_bytes(),
            || {
                self.capture(&[
                    "rev-parse",
                    "--is-shallow-repository",
                    "--is-bare-repository",
                    "--show-object-format",
                    "HEAD^{commit}",
                    "--symbolic-full-name",
                    "HEAD",
                ])
            },
        )?;
        let (mut state, flags) = (refs?, flags?);
        let refs_len = state.len();
        let display = String::from_utf8_lossy(&flags.stdout);
        let flags_lines: Vec<_> = display.lines().collect();
        let (shallow, bare, format, tip, branch) = match flags_lines.as_slice() {
            [shallow, bare, format, tip, branch]
                if flags.status.success() && branch.starts_with("refs/") =>
            {
                validate_oid(tip)?;
                (shallow, bare, format, tip.to_string(), branch.to_string())
            }
            [shallow, bare, format, ..] => {
                // Unborn HEAD still has a branch. Detached HEAD has only an ID.
                let head = self.capture(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])?;
                let tip = if head.status.code() == Some(1) {
                    String::new()
                } else {
                    check_status(&head, "Could not read HEAD")?;
                    parse_oid_output(head.stdout)?
                };
                let branch = self.capture(&["symbolic-ref", "--quiet", "HEAD"])?;
                let branch = if branch.status.code() == Some(1) {
                    String::new()
                } else {
                    check_status(&branch, "Could not read the current branch")?;
                    String::from_utf8_lossy(branch.stdout.trim_ascii_end()).into_owned()
                };
                (shallow, bare, format, tip, branch)
            }
            _ => {
                check_status(&flags, "Could not inspect history format")?;
                return Err("Unsupported repository format".into());
            }
        };
        let boundary_ids = if *shallow == "true" {
            self.shallow_boundaries()?
        } else {
            String::new()
        };

        for part in [
            &tip,
            &branch,
            *shallow,
            &boundary_ids,
            *bare,
            *format,
            request.scope,
            request.order,
            request.filter,
            request.query,
        ] {
            state.push(0);
            state.extend_from_slice(part.as_bytes());
        }
        let sha256 = match *format {
            "sha1" => false,
            "sha256" => true,
            _ => return Err("Unsupported repository format".into()),
        };
        if !matches!(request.scope, "head" | "all") {
            validate_oid(request.scope)?;
            if request.scope.len() != if sha256 { 64 } else { 40 } {
                return Err("Select a full commit ID.".into());
            }
        }
        let snapshot = Self::digest(&state, sha256);
        let before_additions = if additions.is_empty() {
            None
        } else {
            Some(Self::before_added_branches(
                &state, refs_len, additions, sha256,
            )?)
        };
        state.truncate(refs_len);
        Ok(GraphState {
            tip,
            branch,
            shallow: shallow.to_string(),
            bare: bare.to_string(),
            boundary_ids,
            snapshot,
            refs: state,
            before_additions,
        })
    }

    // The app can create and display a branch without reloading an open edit.
    // Only ignore its exact ref and tip for this comparison. A missing or moved
    // branch must still trigger the notice, even if all other refs match.
    fn before_added_branches(
        state: &[u8],
        refs_len: usize,
        additions: &str,
        sha256: bool,
    ) -> Result<String, String> {
        if additions.len() > MAX_REFS {
            return Err("Too many branches to compare.".into());
        }
        let mut added = BTreeSet::new();
        for line in additions.split('\n') {
            let (name, oid) = line.split_once('\t').ok_or("Invalid branch")?;
            validate_oid(oid)?;
            if !name.starts_with("refs/heads/")
                || name == "refs/heads/"
                || name.contains(['\t', '\r', '\0'])
            {
                return Err("Invalid branch".into());
            }
            added.insert(format!("{name}\0{oid}\0commit\0\0").into_bytes());
        }
        let (refs, context) = state.split_at(refs_len);
        let mut original = Vec::with_capacity(state.len());
        for line in refs.split_inclusive(|b| *b == b'\n') {
            if !added.remove(line.trim_ascii_end()) {
                original.extend_from_slice(line);
            }
        }
        if !added.is_empty() {
            return Ok(String::new());
        }
        original.extend_from_slice(context);
        Ok(Self::digest(&original, sha256))
    }

    /// Recheck the loaded graph without requesting any commit bodies.
    pub fn graph_snapshot(
        &self,
        request: GraphQuery<'_>,
        additions: &str,
    ) -> Result<Vec<String>, String> {
        let state = self.graph_state(&request, additions)?;
        let mut fields = vec![state.branch, state.tip, state.snapshot];
        fields.extend(state.before_additions);
        Ok(fields)
    }

    /// IDs and reference targets are separate from free-form commit text.
    /// Bind later pages to the first page's exact refs, HEAD and query.
    pub fn graph(
        &self,
        request: GraphQuery<'_>,
        batch: &mut Option<BatchCatFile>,
    ) -> Result<Vec<String>, String> {
        let GraphState {
            tip,
            branch,
            shallow,
            bare,
            boundary_ids,
            snapshot,
            refs,
            ..
        } = self.graph_state(&request, "")?;
        if !request.snapshot.is_empty() && request.snapshot != snapshot {
            return Err(
                "Branches or the history filter changed. Refresh the graph to continue.".into(),
            );
        }
        let refs = self.refs(&refs)?;
        let boundaries: BTreeSet<_> = boundary_ids.lines().collect();
        let mut roots = BTreeSet::new();
        match request.scope {
            "head" | "all" => {
                if !tip.is_empty() {
                    roots.insert(tip.as_str());
                }
                if request.scope == "all" {
                    roots.extend(
                        refs.iter()
                            .filter(|reference| reference.kind != "backup")
                            .map(|reference| reference.oid.as_str()),
                    );
                }
            }
            id => {
                roots.insert(id);
            }
        }
        let mut args = vec!["--literal-pathspecs".to_owned()];
        if !request.query.is_empty() && matches!(request.filter, "follow" | "code") {
            // Rename following and pickaxe searches require the diff-aware
            // log walker. Emit only IDs, never a repository-defined format.
            args.extend(
                [
                    "log",
                    "--format=%H",
                    "--no-patch",
                    "--no-show-signature",
                    "--no-notes",
                    "--no-decorate",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--find-renames=50%",
                    "-l200",
                    "--root",
                ]
                .map(str::to_owned),
            );
        } else {
            args.push("rev-list".into());
        }
        args.extend([
            "--stdin".into(),
            format!("--max-count={}", PAGE + 1),
            format!("--skip={}", request.offset),
        ]);
        match request.order {
            "topo" => args.push("--topo-order".into()),
            "date" => args.push("--date-order".into()),
            "first" => args.extend(["--first-parent".into(), "--topo-order".into()]),
            _ => return Err("Unknown graph ordering.".into()),
        }
        if !request.query.is_empty() {
            match request.filter {
                "grep" | "author" | "committer" => {
                    args.extend([
                        "--fixed-strings".into(),
                        "--regexp-ignore-case".into(),
                        format!("--{}={}", request.filter, request.query),
                    ]);
                }
                "code" => args.push(format!("-S{}", request.query)),
                "path" | "follow" => {
                    if request.query.starts_with(['/', '\\'])
                        || request.query.split(['/', '\\']).any(|part| part == "..")
                    {
                        return Err("Choose a path inside this repository.".into());
                    }
                    args.push(
                        if request.filter == "follow" {
                            "--follow"
                        } else {
                            "--full-history"
                        }
                        .into(),
                    );
                }
                _ => return Err("Choose a supported history filter.".into()),
            }
        }
        args.push("--".into());
        if matches!(request.filter, "path" | "follow") && !request.query.is_empty() {
            args.push(request.query.into());
        }
        let mut listing = Vec::new();
        if !roots.is_empty() {
            let mut input = Vec::new();
            for root in roots {
                input.extend_from_slice(root.as_bytes());
                input.push(b'\n');
            }
            let args: Vec<_> = args.iter().map(String::as_str).collect();
            let output = self.capture_with_input(&args, &input)?;
            check_status(
                &output,
                "Could not read local history. Check that the required objects are present",
            )?;
            listing = output.stdout;
        }
        let lines = std::str::from_utf8(&listing).map_err(|_| "Git returned invalid commit IDs")?;
        let mut entries = Vec::new();
        for oid in lines.lines() {
            validate_oid(oid)?;
            entries.push(oid);
        }
        let more = entries.len() > PAGE;
        entries.truncate(PAGE);
        let mut fields = vec![
            tip,
            branch,
            shallow,
            bare,
            snapshot,
            if more { "1" } else { "0" }.into(),
            refs.len().to_string(),
        ];
        for reference in refs {
            fields.extend([reference.name, reference.oid, reference.kind.into()]);
        }
        if entries.is_empty() {
            return Ok(fields);
        }
        let batch = self.reader(batch)?;
        for chunk in entries.chunks(BatchCatFile::MAX_REQUESTS) {
            batch.queue_commits(chunk)?;
            for &id in chunk {
                let (raw, truncated) = batch.read_prefix(id, 64 * 1024)?;
                let mut row = display_fields(id, &raw, truncated, false);
                if boundaries.contains(id) && !row[1].is_empty() {
                    row[11].push_str(" shallow");
                }
                fields.extend(row);
            }
        }
        Ok(fields)
    }

    pub fn detail(
        &self,
        oid: &str,
        batch: &mut Option<BatchCatFile>,
    ) -> Result<Vec<String>, String> {
        let (_, raw, truncated) = self.preview_object(batch, oid, "commit", 1024 * 1024)?;
        Ok(display_fields(oid, &raw, truncated, true))
    }

    pub fn diff(
        &self,
        base: &str,
        oid: &str,
        whitespace: &str,
        context: &str,
        batch: &mut Option<BatchCatFile>,
    ) -> Result<Vec<String>, String> {
        validate_oid(oid)?;
        let mut command = self.command();
        command.args([
            "-c",
            "core.quotePath=true",
            "-c",
            "diff.submodule=short",
            "diff-tree",
            "--root",
            "-r",
            "--no-commit-id",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--find-renames=50%",
            "-l200",
            "--no-relative",
            "--numstat",
            "-z",
            "--patch",
        ]);
        match whitespace {
            "ignore" => {
                command.arg("--ignore-all-space");
            }
            "exact" => {}
            _ => return Err("Invalid whitespace mode.".into()),
        }
        if !matches!(context, "0" | "3" | "10" | "30") {
            return Err("Invalid diff context.".into());
        }
        command.arg(format!("--unified={context}"));
        if base.is_empty() {
            if !self.detail(oid, batch)?[1].is_empty() {
                return Err("Choose a parent to compare against.".into());
            }
        } else {
            validate_oid(base)?;
            if base.len() != oid.len() {
                return Err("The two commit IDs do not use the same format.".into());
            }
            let batch = self.reader(batch)?;
            batch.expect(oid, "commit")?;
            batch.expect(base, "commit")?;
            command.arg(base);
        }
        command.arg(oid).arg("--");
        let (bytes, clipped) =
            bounded_output(&mut command, MAX_DIFF, "Could not read the local diff")?;
        parse_diff(&bytes, clipped)
    }

    fn local_branch_ref(&self, name: &str) -> Result<String, String> {
        if name.is_empty() || name.starts_with('-') || name == "HEAD" || name.len() > 1024 {
            return Err("Enter a valid new branch name.".into());
        }
        let reference = format!("refs/heads/{name}");
        let valid = self.capture(&["check-ref-format", &reference])?;
        check_status(&valid, "Invalid branch name")?;
        Ok(reference)
    }

    pub fn branch_tip(&self, name: &str) -> Result<String, String> {
        let reference = self.local_branch_ref(name)?;
        let result = self.capture(&["show-ref", "--verify", "--hash", &reference])?;
        check_status(&result, "Could not confirm the local branch")?;
        parse_oid_output(result.stdout)
    }

    pub fn branch_from(&self, oid: &str, name: &str) -> Result<(), String> {
        validate_oid(oid)?;
        self.local_branch_ref(name)?;
        self.cat_file_batch()?.expect(oid, "commit")?;
        self.check_repository()?;
        let result = self.capture(&["branch", "--no-track", "--", name, oid])?;
        check_status(&result, "Could not create the branch")
    }
}

// Git emits NUL-delimited numstat entries, then a blank NUL and the patch.
// Renames have an empty path followed by two separate path fields.
fn parse_diff(bytes: &[u8], clipped: bool) -> Result<Vec<String>, String> {
    let mut fields = vec![if clipped { "1" } else { "0" }.to_owned(), String::new()];
    let mut remaining = bytes;
    let invalid = "Git returned incomplete file statistics.";
    while !remaining.is_empty() && remaining[0] != 0 {
        let Some(end) = remaining.iter().position(|byte| *byte == 0) else {
            if clipped {
                return Ok(fields);
            }
            return Err(invalid.into());
        };
        let mut row = remaining[..end].splitn(3, |byte| *byte == b'\t');
        let added = row.next().ok_or(invalid)?;
        let deleted = row.next().ok_or(invalid)?;
        let path = row.next().ok_or(invalid)?;
        remaining = &remaining[end + 1..];
        let mut paths = [b"".as_slice(), path];
        if path.is_empty() {
            for path in &mut paths {
                let Some(end) = remaining.iter().position(|byte| *byte == 0) else {
                    if clipped {
                        return Ok(fields);
                    }
                    return Err(invalid.into());
                };
                *path = &remaining[..end];
                remaining = &remaining[end + 1..];
            }
        }
        fields.extend(
            [added, deleted, paths[0], paths[1]]
                .map(|part| String::from_utf8_lossy(part).into_owned()),
        );
    }
    fields[1] = String::from_utf8_lossy(remaining.strip_prefix(&[0]).unwrap_or(remaining))
        .replace('\0', "�");
    Ok(fields)
}
