---
name: audit-git-autopen
description: "Audit Git Autopen's history browsing and rewriting, OpenPGP and SSH signing, repository safety, configuration, and release checks; verify and prioritize findings and follow up on audit fixes. Use for full or scoped project audits, not creating audit skills or routine feature work."
---

# Audit Git Autopen

Audit the Electron desktop app and its dependency-free Rust engine against its lossless history and recoverable failure guarantees. Read [project-context.md](references/project-context.md) before investigating; it maps consequential flows to source and tests. Read [reporting.md](references/reporting.md) before writing reports.

## Contract and scope

Resolve the current repository root from the checkout, not an old app path. Refresh root/nested AGENTS.md, README.md, Cargo.toml, rust-toolchain.toml, workflows, and the anchors below against the requested baseline and existing edits. Source paths in the context reference are relative to that root.

AGENTS.md's History guarantees and README.md's Safety rules own these requirements:

- Preview writes no objects or refs. Apply changes only the current branch and creates its backup; setup changes only the local profile, leaving future signing settings alone.
- Match the exact selected author/committer identity. Verify OpenPGP against the primary fingerprint with signing subkeys supported. Require the pinned SSH public key, exact case-sensitive fingerprint and `git` namespace. Check the allowed principal when invoking OpenSSH.
- Preserve bytes outside the reviewed fields and necessary parent and signature updates. Structural edits require explicit review. Preserve the final tree and reject accidental convergence or invalidation of protected signatures.
- Verify every newly signed commit before a final safety and branch/tip recheck and an atomic backup/branch transaction with an expected old tip. Failures before the commit request may leave unreachable objects, but must not move refs. A missing acknowledgement after requesting commit is an uncertain outcome; report branch, backup, and tips for inspection.
- Repeat signing is idempotent. Refuse affected nonmatching signed descendants and embedded signed merge tags instead of discarding signatures.

Audit-only means investigation and reports, not application fixes, setup on this checkout, history rewrites, dependency changes, commits, pushes, or releases. Preserve existing edits. Reproduction uses disposable repositories and isolated Git configuration, keyrings, homes and SSH agents following tests/support/mod.rs; never use personal keys or rewrite the developer checkout. For any ad-hoc shell probe or fixture script, enable fail-fast (`set -euo pipefail` / `$ErrorActionPreference = 'Stop'`), verify non-empty disposable `GNUPGHOME` and working directory outside the checkout before running `gpg`, `git` or `ssh-keygen`, avoid `mkdir -m700` on Windows/MSYS2, keep scratch files out of the repo, never overwrite host `node_modules/` or `target/` from a cross-OS container, and stop isolated daemons (`gpgconf --kill all`, test `ssh-agent`) plus remove temp directories and test Docker images/volumes when finished. Existing user authorization for remediation remains valid.

A scoped audit follows only the selected behavior and consequential dependencies. Missing tools or unsettled product intent are coverage gaps, not defects. Do not impose a finding quota.

## Prepare a run

Record revision, dirty state, requested scope, and exclusions. Exclude node_modules/, dist/, build/engine/, target/, .git/ internals, and old audit runs from source scans. Revalidate prior findings before reuse.

The bundled report helper requires Python 3.9+ and Git; Python is audit tooling, not an application dependency. From the resolved repository root run:

```console
python .agents/skills/audit-git-autopen/scripts/audit_workspace.py init --repo . --local-ignore
```

Use the returned unique run directory under .project-audit/. The helper may append the report ignore rule to Git's info/exclude, checks actual files, and refuses tracked or redirected report storage. Keep previous runs unchanged and skill source available to version control. Never automatically untrack reports. If Python/Git is unavailable, record the storage blocker and retain the audit response in the conversation until equivalent verified storage is available; do not claim saved reports.

Fill run.md with a coverage table: area, owner, inspected boundaries, covered/planned/out-of-scope/uncovered status, report, and gaps. Account for logging, configuration, and guidance in each applicable area.

## Investigate

Use the context reference's source/contract/test map. Keep these coupled paths together:

1. **Rewrite integrity and transaction:** planning, parent mapping, byte reconstruction, signature verification, safety recheck, and ref update. Probe merge topology, SHA-1/SHA-256 handling, foreign signatures, no-op runs, interrupted processes, and branch/tip races.
2. **Setup and signing configuration:** native picker selections, desktop form and IPC, v1/v2/v3 profiles, exact identity, GnuPG and OpenSSH discovery, key metadata, signing proofs, public-key copy, and effective settings in both signing and verification.
3. **Process and operator evidence:** batch-reader framing/lifetime, pipe writes/draining/waits, captured versus inherited stderr, exit code, and success output relative to actual ref state. Correlate failures using commit IDs and isolated before/after snapshots.
4. **History browser and editor**. Trace graph pagination, view restoration, menu selection scope, comparison pins, DAG edges, literal searches, rename detection, reflog and object reads, line attribution, verification badges and diff limits. Verify undo and redo against the original and new tips, locked backups, session scope and recovery records. Check selected IDs, metadata and structure requests, before/after review, signed descendants, the final tree and recovery against real isolated repositories.
5. **Verification and delivery guidance:** fixture isolation, platform-specific tests, pinned/MSRV compiler checks, release target/artifact chain, and README/help/AGENTS/skill consistency.

Investigate locally unless delegation is requested by the user or applicable instructions. If delegated, give each auditor a bounded ownership area, root/run paths, baseline, exclusions, relevant checks, and one agents/<assignment>.md to write; the coordinator owns integration evidence, shared checks, and reconciliation. Preserve all substantive auditor reports and follow-ups, including clean or failed work. A sequential audit records its lack of independent review.

Trace actual implementations past suspicious files into consumers and failure handling. Resolve configuration from inputs/defaults through loaders into each subprocess; test unset, empty, malformed, and conflicting inputs when they affect behavior. Compare docs' intended guarantees with actual code and tests; a test passing does not settle a contradictory product requirement.

For version-dependent Git, GnuPG, OpenSSH, Rust/Cargo, or workflow-service behavior, inspect relevant versions and use Context7 (resolve-library-id, then query-docs per concept) as project instructions require. If unavailable, use primary documentation and state the limitation. Do not send private source or credentials in documentation queries.

Trace desktop operations from the sandboxed renderer through preload, the main-process
workspace and the private native engine. Inspect review invalidation and confirmation,
recent folder authorization, child lifecycle, backup recovery and packaged sidecar
paths. Exercise the disposable Electron window flow described in the project map.

## Verify and reconcile

Use focused checks from the context reference; record command, working directory, result, and prerequisites in validation.md. Do not run real signing without isolated fixtures. Broad checks belong to a full audit or authorized Rust remediation, not merely a documentation follow-up.

Accept findings only with a real trigger, expected/actual behavior, consequential impact, and reproduction or corroborated static trace. Retain unresolved runtime assumptions as needs-evidence. Challenge consequential claims against contrary evidence. Distinguish application defects from missing infrastructure, untested risks, preferences, and documentation ambiguities.

Classify every candidate as accepted, duplicate, rejected, or needs-evidence. Use the reporting reference's ISS-### and GRP-### IDs and scoring: priority 0-3, difficulty 1-5, complexity 1/2/3/5/8/13/21 with a range, evidence confidence, and estimate confidence. Give each accepted issue one owning fix group with observable acceptance checks and acyclic dependencies. Count shared implementation/testing once; include necessary configuration, docs, desktop History guide, and AI-guidance maintenance in fix scope.

## Complete

Write run.md, agents/<assignment>.md (including a sequential report), validation.md, canonical accepted issues/groups, and summary.md as specified by the reporting reference. Zero accepted issues is valid. Preserve follow-up conclusions in separate dated/incremented records.

Verify links, unique IDs, reciprocal membership, counts, scores, dependencies, and coverage. From the repository root run:

```console
python .agents/skills/audit-git-autopen/scripts/audit_workspace.py verify --repo .
```

Compare the final working tree with the baseline. A complete audit accounts for every in-scope execution/failure path, logging boundary, effective configuration, guidance claim, and applicable check; otherwise label it partial and name the gaps. Final response links the saved summary and states material verification limits.

For authorized remediation, revalidate the issue, follow group dependencies, and make the smallest complete correction across implementation, consumers, tests, configuration, README/help, and affected AI guidance. Follow AGENTS.md's required checks before claiming resolution. Do not edit away original evidence; append acceptance results.
