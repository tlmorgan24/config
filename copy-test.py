"""Run with python3 copy-test.py (requires bash and rsync; never installs into the real home directory)."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent
COPY = (ROOT / "copy.sh").read_text()


class CopyLayout(unittest.TestCase):
    def test_home_files(self):
        # Run only the initial copy, without builds, downloads, app installation or macOS settings changes.
        script = COPY.split("# Ensure custom commands are accessible.", 1)[0]
        with tempfile.TemporaryDirectory(prefix="config home ") as directory:
            env = dict(os.environ, HOME=directory)
            # Exercise the real filters as both a dry run and a copy into an isolated destination.
            for program in (script.replace("rsync -av ", "rsync -anv ", 1), script):
                subprocess.run(["bash", "-c", program, str(ROOT / "copy.sh")], env=env,
                               check=True, capture_output=True, text=True)
            home = Path(directory)
            self.assertEqual([p.relative_to(home / "comment-format").as_posix()
                              for p in (home / "comment-format").rglob("*")], ["config.jsonc"])
            for name in ("cmdlog", "git-tools", "vscode-extensions", "copy-test.py"):
                self.assertFalse((home / name).exists(), name)
            for name in (".zsh/fzf/fzf-search-test.py", ".zsh/fd/fd-invert-test.py",
                         ".zsh/highlighting/output-test.py", ".zsh/text-processing/perlify/perlify-test",
                         ".zsh/text-processing/perlify/perlify-awk-test",
                         ".zsh/text-processing/perlify/perlify-model-test"):
                self.assertFalse((home / name).exists(), name)
            for name in (".local/bin/pdfcrop", ".local/share/zoxide/preview",
                         ".local/share/browse/browse-action", ".local/share/browse/provide-contents",
                         ".local/share/browse/provide-all-contents", ".local/share/browse/display-contents",
                         ".local/share/git-tools/preview", ".local/share/claude-transcripts/_claude-transcript"):
                self.assertTrue(os.access(home / name, os.X_OK), name)
            for name in ("browse-action", "provide-contents", "provide-all-contents", "display-contents",
                         "display-logs", "lsc", "_claude-transcript"):
                self.assertFalse((home / ".local/bin" / name).exists(), name)

    def test_extension_files(self):
        # Use the packaging command's actual filters, without installing extensions or downloading dependencies.
        definitions = COPY.split("rsync -av", 1)[0]
        copy = COPY.split("    rsync -a --exclude='/node_modules/'", 1)[1].split("\n    if ", 1)[0]
        script = definitions + '\nsource_dir=$1\nvsix_dir=$2\n' + "rsync -a --exclude='/node_modules/'" + copy
        with tempfile.TemporaryDirectory(prefix="config extensions ") as directory:
            for source in sorted((ROOT / "vscode-extensions").iterdir()):
                if not source.is_dir():
                    continue
                with self.subTest(extension=source.name):
                    package = Path(directory) / source.name
                    (package / "extension").mkdir(parents=True)
                    subprocess.run(["bash", "-c", script, str(ROOT / "copy.sh"), str(source), str(package)],
                                   check=True, capture_output=True, text=True)
                    files = [p.relative_to(package / "extension").as_posix()
                             for p in (package / "extension").rglob("*") if p.is_file()]
                    self.assertIn("extension.js", files)
                    self.assertIn("package.json", files)
                    self.assertFalse(any(".test." in p or p.startswith("node_modules/") for p in files), files)


if __name__ == "__main__":
    unittest.main()
