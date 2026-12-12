#!/usr/bin/env python3
"""Create or verify Git-ignored audit storage. Requires Python 3.9+ and Git."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timezone
from uuid import uuid4


DIRECTORY = ".project-audit"
RULE = b"/.project-audit/"


class AuditError(Exception):
    pass


def git(directory, *arguments, data=None, allowed=(0,)):
    result = subprocess.run(
        ["git", "-C", str(directory), *arguments],
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        timeout=30,
        check=False,
    )
    if result.returncode not in allowed:
        message = result.stderr.decode("utf-8", errors="replace").strip()
        raise AuditError(message or "Git command failed: " + " ".join(arguments))
    return result


def redirected(path):
    return path.is_symlink() or getattr(path, "is_junction", lambda: False)()


def git_path_output(output):
    """Remove the protocol newline, preserving native trailing path characters."""
    if not output.endswith(b"\n"):
        raise AuditError("Git returned an unterminated path.")
    output = output[:-1]
    if os.name == "nt" and output.endswith(b"\r"):
        output = output[:-1]
    if not output or b"\0" in output:
        raise AuditError("Git returned an empty or NUL-containing path.")
    return Path(os.fsdecode(output))


def repository_root(directory):
    directory = directory.expanduser().resolve(strict=True)
    if not directory.is_dir():
        raise AuditError("--repo must be a directory inside a Git worktree.")
    root = git(directory, "rev-parse", "--show-toplevel").stdout
    return git_path_output(root).resolve(strict=True)


def audit_paths(root):
    """Reject tracked/redirected storage; return actual and prospective paths."""
    if git(root, "ls-files", "-z", "--", DIRECTORY).stdout:
        raise AuditError("Audit storage contains tracked paths; do not write reports or untrack files automatically.")
    audit = root / DIRECTORY
    if redirected(audit) or audit.resolve() != audit:
        raise AuditError("Audit storage must be a real directory directly inside this worktree.")
    paths = [DIRECTORY + "/", DIRECTORY + "/probe.md", DIRECTORY + "/probe/summary.md"]
    if audit.exists():
        if not audit.is_dir():
            raise AuditError("Audit storage path already exists and is not a directory.")
        pending = [audit]
        while pending:
            directory = pending.pop()
            if directory.resolve(strict=True) != directory:
                raise AuditError("Redirected directory inside audit storage: " + str(directory))
            # Each parent has already been checked. scandir supplies the child
            # name and type without resolving every ancestor again for each file.
            with os.scandir(directory) as entries:
                for entry in entries:
                    if entry.is_symlink() or (
                        os.name == "nt"
                        and entry.stat(follow_symlinks=False).st_reparse_tag
                        & 0x20000000  # Windows name-surrogate reparse point, including junctions.
                    ):
                        raise AuditError("Redirected path inside audit storage: " + entry.path)
                    is_dir = entry.is_dir(follow_symlinks=False)
                    if not is_dir and not entry.is_file(follow_symlinks=False):
                        raise AuditError("Unsupported special file inside audit storage: " + entry.path)
                    path = Path(entry.path)
                    relative = path.relative_to(root).as_posix()
                    paths.append(relative + ("/" if is_dir else ""))
                    if is_dir:
                        pending.append(path)
    return list(dict.fromkeys(paths))


def unignored_paths(root, paths):
    data = b"\0".join(os.fsencode(path) for path in paths) + b"\0"
    result = git(
        root, "check-ignore", "--verbose", "--non-matching", "-z", "--stdin",
        data=data, allowed=(0, 1),
    )
    fields = result.stdout.split(b"\0")
    if fields[-1] == b"":
        fields.pop()
    if len(fields) != 4 * len(paths):
        raise AuditError("Git returned an unexpected ignore-check result.")
    return [
        os.fsdecode(fields[index + 3])
        for index in range(0, len(fields), 4)
        if not fields[index + 2] or fields[index + 2].startswith(b"!")
    ]


def ensure_ignored(root, paths, local_ignore):
    if not unignored_paths(root, paths):
        return None
    if local_ignore:
        resolved = git(root, "rev-parse", "--git-path", "info/exclude").stdout
        ignore = git_path_output(resolved)
        if not ignore.is_absolute():
            ignore = root / ignore
        ignore = ignore.absolute()
    else:
        ignore = root / ".gitignore"
    if redirected(ignore) or (ignore.exists() and not ignore.is_file()):
        raise AuditError("Ignore target must be a regular file: " + str(ignore))
    existed = ignore.exists()
    original = ignore.read_bytes() if existed else b""
    if b"\0" in original or original.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise AuditError("Unsupported ignore-file encoding; preserve and inspect it manually.")
    newline = b"\r\n" if b"\r\n" in original else b"\n"
    addition = (newline if original and not original.endswith(b"\n") else b"") + RULE + newline
    ignore.parent.mkdir(parents=True, exist_ok=True)
    with ignore.open("ab") as stream:
        stream.write(addition)
    missing = unignored_paths(root, paths)
    if missing:
        # Restore only our own append; never overwrite a concurrent edit.
        if ignore.read_bytes() == original + addition:
            if existed:
                ignore.write_bytes(original)
            else:
                ignore.unlink()
        raise AuditError(
            "Ignore rules still expose audit paths. A higher-precedence or nested rule may override "
            + str(ignore) + ". No new reports were written."
        )
    return str(ignore)


def verify(root):
    paths = audit_paths(root)
    missing = unignored_paths(root, paths)
    if missing:
        raise AuditError("Audit paths are not ignored: " + ", ".join(missing[:8]))
    return {
        "repository": str(root),
        "audit_directory": str(root / DIRECTORY),
        "ignored": True,
        "tracked_artifacts": 0,
        "checked_paths": len(paths),
    }


def initialize(root, local_ignore):
    paths = audit_paths(root)
    revision = git(root, "rev-parse", "--verify", "HEAD", allowed=(0, 128))
    head = revision.stdout.decode().strip() if revision.returncode == 0 else "unborn"
    branch_result = git(root, "symbolic-ref", "--quiet", "--short", "HEAD", allowed=(0, 1))
    branch = branch_result.stdout.decode("utf-8", errors="replace").strip() or "detached"
    baseline = git(root, "status", "--short").stdout.decode("utf-8", errors="replace").rstrip()
    ignore_changed = ensure_ignored(root, paths, local_ignore)
    now = datetime.now(timezone.utc)
    run_id = now.strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex[:8]
    run = root / DIRECTORY / run_id
    run.mkdir(parents=True, exist_ok=False)
    for name in ("agents", "issues", "groups"):
        (run / name).mkdir()
    (run / "run.md").write_text(
        "# Project audit run " + run_id + "\n\n"
        + "- Status: in-progress\n"
        + "- Started (UTC): " + now.isoformat() + "\n"
        + "- Repository: " + str(root) + "\n"
        + "- HEAD: " + head + "\n"
        + "- Branch: " + branch + "\n"
        + "- Ignore file changed: " + (ignore_changed or "none; already ignored") + "\n"
        + "\n## Working-tree baseline before audit setup\n\n```text\n"
        + (baseline or "clean") + "\n```\n",
        encoding="utf-8",
    )
    result = verify(root)
    result.update({"run_id": run_id, "run_directory": str(run), "ignore_file_changed": ignore_changed})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("init", "verify"):
        command = commands.add_parser(name)
        command.add_argument("--repo", type=Path, default=Path.cwd())
        if name == "init":
            command.add_argument("--local-ignore", action="store_true", help="Use Git info/exclude instead of .gitignore.")
    args = parser.parse_args()
    try:
        root = repository_root(args.repo)
        result = initialize(root, args.local_ignore) if args.command == "init" else verify(root)
        print(json.dumps(result, indent=2))
    except (AuditError, OSError, subprocess.TimeoutExpired) as error:
        print("Audit workspace error: " + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
