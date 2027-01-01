"""Compile until the stage deadline. Verify Ninja's state on both sides of a handoff."""
import ctypes
import json
import os
import shutil
import signal
import subprocess
import sys
import time

from source import OUT, ROOT, SRC, VERSION, environment

NINJA = SRC / "third_party/ninja/ninja.exe"
TARGETS = ["cef:cefsimple_dll", "cef:bootstrap", "cef:bootstrapc"]
PROGRESS = OUT / "progress.json"


def sample():
    # Check old as well as recent outputs. Ninja will also check their header deps.
    names = []
    with (OUT / ".ninja_log").open(encoding="utf-8") as log:
        for line in log:
            fields = line.split("\t")
            if len(fields) >= 5 and fields[3].endswith(".obj") and (OUT / fields[3]).exists():
                names.append(fields[3])
    if not names:
        raise RuntimeError("No C++ objects compiled")
    return {name: (OUT / name).stat().st_mtime_ns for name in names[::max(1, len(names) // 12)][:12]}


def pending_edges():
    result = subprocess.run([NINJA, "-n", *TARGETS], cwd=OUT,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, check=True)
    if "ninja: no work to do." in result.stdout:
        return 0
    return sum(1 for line in result.stdout.splitlines() if line.startswith("["))


def check_resume(progress, pending=None):
    for name, timestamp in progress["objects"].items():
        if (OUT / name).stat().st_mtime_ns != timestamp:
            raise RuntimeError(f"Timestamp changed for {name}")
    for name in (".ninja_deps", ".ninja_log"):
        if (OUT / name).stat().st_size != progress[name]:
            raise RuntimeError(f"Lost {name}")
    result = subprocess.check_output([NINJA, "-n", *progress["objects"]], cwd=OUT, text=True)
    if "ninja: no work to do." not in result:
        raise RuntimeError(f"Restored objects need rebuilding: {result[:2000]}")
    print("Ninja reports no work for the restored objects:", *progress["objects"])
    saved = progress.get("pending")
    if saved is not None and pending is not None:
        delta = pending - saved
        print(f"Pending edges on resume: saved={saved}, restored={pending} (delta={delta:+d})")
        if delta > 50:
            raise RuntimeError(f"Too many edges invalidated on resume: +{delta}")


def compile_for(seconds):
    # A hosted worker may have redirected I/O with no console. Give Ninja a
    # console so Ctrl+Break can stop its children and flush both Ninja logs.
    kernel = ctypes.windll.kernel32
    if not kernel.GetConsoleCP() and not kernel.AllocConsole():
        raise ctypes.WinError()
    with subprocess.Popen([NINJA, "-j", "3", *TARGETS], cwd=OUT,
                          creationflags=subprocess.CREATE_NEW_PROCESS_GROUP) as process:
        try:
            code = process.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            print("Saving progress at the stage boundary")
            try:
                process.send_signal(signal.CTRL_BREAK_EVENT)
                code = process.wait(timeout=120)
            except (OSError, subprocess.TimeoutExpired):
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)])
                raise
            if code == 2:
                return False
        if code:
            raise subprocess.CalledProcessError(code, process.args)
        return True


def stage(mode):
    environment()
    record = json.loads((ROOT / "build.json").read_text())
    if record["version"] != VERSION or record["msvc"] != os.environ["MSVC_VERSION"]:
        raise RuntimeError("Source version or installed compiler changed. Start a fresh build.")
    before = pending_edges()
    print("Pending edges before Ninja:", before)
    previous = None
    if PROGRESS.exists():
        previous = json.loads(PROGRESS.read_text())
        check_resume(previous, pending=before)
    elif mode != "first":
        raise RuntimeError("Missing previous stage")
    print("Free GiB before Ninja:", shutil.disk_usage(ROOT).free >> 30)
    # Budget restore time too, leaving at least 70 minutes for checkpoint or package.
    seconds = 240 if mode != "build" else int(os.environ["DEADLINE"]) - int(time.time())
    if seconds < 180:
        raise RuntimeError("Too little time left after restore")
    done = compile_for(seconds)
    if done and mode != "build":
        raise RuntimeError("Unexpectedly short CEF build")
    objects = sample()
    if previous:
        for name, timestamp in previous["objects"].items():
            if (OUT / name).stat().st_mtime_ns != timestamp:
                raise RuntimeError(f"Ninja rebuilt {name}")
        if not done and (OUT / ".ninja_log").stat().st_mtime_ns <= previous["last_write"]:
            raise RuntimeError("No new Ninja work")
    after = 0 if done else pending_edges()
    print(f"Pending edges after Ninja: {after} (completed {before - after})")
    progress = {
        "objects": objects,
        "last_write": (OUT / ".ninja_log").stat().st_mtime_ns,
        "pending": after,
    }
    for name in (".ninja_log", ".ninja_deps"):
        progress[name] = (OUT / name).stat().st_size
    print(progress)
    PROGRESS.write_text(json.dumps(progress))
    print("Free GiB after Ninja:", shutil.disk_usage(ROOT).free >> 30)
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"done={str(done).lower()}", file=output)


if __name__ == "__main__":
    stage(sys.argv[1])
