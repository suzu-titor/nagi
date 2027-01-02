"""Exercise the archive and resume checks with real Ninja, without a Chromium checkout."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import archive
import source
import stage


class Handoff(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "Windows console control")
    def test_interrupt(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            (out / "build.ninja").write_text(
                "rule slow\n"
                "  command = python -c \"import time; time.sleep(30)\"\n"
                "build probe.obj: slow\n"
            )
            with (patch.object(stage, "OUT", out),
                  patch.object(stage, "NINJA", shutil.which("ninja")),
                  patch.object(stage, "TARGETS", ["probe.obj"])):
                self.assertFalse(stage.compile_for(3))

    def test_restore_skips_only_unix_launchers(self):
        with tempfile.TemporaryDirectory() as folder:
            scratch = Path(folder)
            root = scratch / "tree"
            for package in ("chromium-bidi", "devtools-frontend/src"):
                bins = root / "src/third_party" / package / "node_modules/.bin"
                bins.mkdir(parents=True)
                (bins / "tsc.cmd").write_text("windows")
                target = bins.parent / "typescript/bin/tsc"
                target.parent.mkdir(parents=True)
                target.write_text("compiler")
                if os.name == "nt":
                    (bins / "tsc").write_text("unix")
                else:
                    (bins / "tsc").symlink_to("../typescript/bin/tsc")
            with (patch.dict(os.environ, ARCHIVE=str(scratch)),
                  patch.object(archive, "ROOT", root),
                  patch.object(archive, "run", lambda *args: source.run(*args, cwd=root))):
                (scratch / "sources").mkdir()
                source.run("7z", "a", "-tzip", "-snl", "-v1m",
                           scratch / "sources/sources.zip", "src", cwd=root)
                shutil.rmtree(root)
                archive.archive("load", "sources")
            for package in ("chromium-bidi", "devtools-frontend/src"):
                bins = root / "src/third_party" / package / "node_modules/.bin"
                self.assertFalse(os.path.lexists(bins / "tsc"))
                self.assertEqual((bins / "tsc.cmd").read_text(), "windows")
                self.assertEqual((bins.parent / "typescript/bin/tsc").read_text(), "compiler")

    def test_round_trip(self):
        with tempfile.TemporaryDirectory() as folder:
            scratch = Path(folder)
            root = scratch / "tree"
            out = root / "src/out/Release_GN_x64"
            out.mkdir(parents=True)
            (root / "depot_tools").mkdir()
            (root / ".gclient").touch()
            (root / "build.json").touch()
            (root / "src/input").write_text("input")
            (out / "build.ninja").write_text(
                "rule generate\n"
                "  deps = gcc\n"
                "  depfile = $out.d\n"
                "  command = python -c \"import shutil; shutil.copyfile('../../input', '$out'); "
                "open('$out.d', 'w').write('$out: ../../input')\"\n"
                "build probe.obj: generate ../../input\n"
                "build another.obj: generate probe.obj\n"
            )
            ninja = shutil.which("ninja")
            subprocess.run([ninja, "probe.obj"], cwd=out, check=True)
            # Linux records nanoseconds, while NTFS stores 100 ns ticks.
            obj = out / "probe.obj"
            stamp = obj.stat().st_mtime_ns // 100 * 100
            os.utime(obj, ns=(stamp, stamp))
            with (patch.dict(os.environ, ARCHIVE=str(scratch)),
                  patch.object(archive, "ROOT", root),
                  patch.object(archive, "run", lambda *args: source.run(*args, cwd=root)),
                  patch.object(stage, "OUT", out), patch.object(stage, "NINJA", ninja)):
                state = {"objects": stage.sample()}
                for name in (".ninja_log", ".ninja_deps"):
                    state[name] = (out / name).stat().st_size
                for name in ("sources", "objects"):
                    archive.archive("save", name)
                shutil.rmtree(root)
                archive.archive("load", "sources")
                self.assertFalse(out.exists())
                archive.archive("load", "objects")
                stage.check_resume(state)
                subprocess.run([ninja, "another.obj"], cwd=out, check=True)
                self.assertEqual(obj.stat().st_mtime_ns, stamp)
                self.assertEqual((out / "another.obj").read_text(), "input")
                os.utime(obj, ns=(stamp, stamp + 1000))
                with self.assertRaisesRegex(RuntimeError, "Timestamp changed"):
                    stage.check_resume(state)


if __name__ == "__main__":
    unittest.main()
