"""Native path framing and audit-storage traversal in disposable repositories."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from audit_workspace import AuditError, audit_paths, git_path_output


class GitPathOutputTests(unittest.TestCase):
    def test_removes_only_protocol_terminator(self):
        self.assertEqual(git_path_output(b"repository\n"), Path("repository"))
        self.assertEqual(git_path_output(b"repository\n\n"), Path("repository\n"))
        self.assertEqual(git_path_output(b"repository \n"), Path("repository "))

    def test_platform_line_endings(self):
        expected = "repository" if os.name == "nt" else "repository\r"
        self.assertEqual(git_path_output(b"repository\r\n"), Path(expected))

    @unittest.skipUnless(os.name == "posix", "Unix native bytes")
    def test_preserves_non_utf8_path(self):
        self.assertEqual(os.fsencode(git_path_output(b"repository\xff\n")), b"repository\xff")

    def test_rejects_malformed_output(self):
        for output in (b"", b"\n", b"repository", b"repository\0\n"):
            with self.subTest(output=output), self.assertRaises(AuditError):
                git_path_output(output)


class AuditStorageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        isolated = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        isolated.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TEMPLATE_DIR="")
        environment = patch.dict(os.environ, isolated, clear=True)
        environment.start()
        self.addCleanup(environment.stop)
        subprocess.run(["git", "init", "--quiet", str(self.root)], check=True)
        self.run_dir = self.root / ".project-audit" / "new"
        self.run_dir.mkdir(parents=True)

    def test_checks_actual_files_and_directories(self):
        (self.run_dir / "report.md").touch()
        paths = audit_paths(self.root)
        self.assertIn(".project-audit/new/", paths)
        self.assertIn(".project-audit/new/report.md", paths)

    @unittest.skipUnless(os.name == "nt", "Windows directory junction")
    def test_refuses_directory_junction(self):
        import _winapi

        target = self.root / "actual"
        target.mkdir()
        _winapi.CreateJunction(str(target), str(self.run_dir / "junction"))
        with self.assertRaisesRegex(AuditError, "Redirected"):
            audit_paths(self.root)

    @unittest.skipUnless(os.name == "posix", "Unix file types")
    def test_refuses_symlinks_and_special_files(self):
        item = self.run_dir / "entry"
        for target in (self.root, self.run_dir, self.root / "absent"):
            with self.subTest(target=target):
                item.symlink_to(target)
                with self.assertRaisesRegex(AuditError, "Redirected"):
                    audit_paths(self.root)
                item.unlink()
        os.mkfifo(item)
        with self.assertRaisesRegex(AuditError, "Unsupported special file"):
            audit_paths(self.root)


if __name__ == "__main__":
    unittest.main()
