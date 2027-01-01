"""Package only a complete build that passed SDK conversion and real playback."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

from source import OUT, ROOT, SRC, TOOLS, VERSION, environment, run
from stage import TARGETS


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def package():
    environment()
    workspace = Path.cwd()
    dist = ROOT / f"cef_binary_{VERSION}_windows64_minimal"
    run(TOOLS / "python3.bat", "make_distrib.py", f"--output-dir={ROOT}",
        "--ninja-build", "--x64-build", "--minimal", "--no-symbols", "--no-docs",
        "--no-archive", cwd=SRC / "cef/tools")

    sdk = ROOT / "sdk"
    # During migration the engine branch's app still targets 156. Test against
    # the 158 binding checkout. On the joined branch use its own sdk.mjs.
    binding = workspace / os.environ.get("BINDING_TREE", ".") / "src-cef"
    run("node", binding / "sdk.mjs", dist, sdk)
    shutil.copy2(sdk / "bootstrap.exe", sdk / "cefsimple.exe")
    shutil.copy2(OUT / "cefsimple.dll", sdk)
    run("node", workspace / "src-cef/engine/play.mjs", sdk / "cefsimple.exe", workspace / "samples")

    result = ROOT / "result"
    result.mkdir()
    archive = result / (dist.name + ".tar.bz2")
    # Pass a relative path so neither Windows bsdtar nor GNU tar mistakes D: for a host.
    run("tar", "-cjf", archive.relative_to(ROOT).as_posix(), dist.name)
    record = json.loads((ROOT / "build.json").read_text())
    record.update(
        compile_commit=os.environ["GITHUB_SHA"], run=os.environ["GITHUB_RUN_ID"],
        targets=TARGETS, ninja_jobs=3, mv2="g_allow_mv2_for_testing = true",
        libcef_sha256=sha256(dist / "Release/libcef.dll"),
        ffmpeg=subprocess.check_output(["git", "rev-parse", "HEAD"],
                                       cwd=SRC / "third_party/ffmpeg", text=True).strip(),
    )
    metadata = result / "build.json"
    metadata.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    (result / "SHA256SUMS").write_text(
        "".join(f"{sha256(file)}  {file.name}\n" for file in (archive, metadata)),
        encoding="utf-8", newline="\n")


if __name__ == "__main__":
    package()
