"""Prepare the Windows x64 tree once. Later jobs restore it at the same path."""
import ast
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path("D:/nagi-cef")
SRC = ROOT / "src"
OUT = SRC / "out/Release_GN_x64"
TOOLS = ROOT / "depot_tools"
VERSION = "158.0.7+g8900448+chromium-158.0.8127.108"
CEF = "89004482e7003e635a6178275ac8c294c1512103"
CHROMIUM = "5ff9b21a37fbc784561076fb23670ae4694bb605"
URL = "https://chromium.googlesource.com/chromium/src.git"
ARGS = (
    "is_official_build=true proprietary_codecs=true ffmpeg_branding=Chrome "
    "symbol_level=0 blink_symbol_level=0 v8_symbol_level=0 use_thin_lto=false "
    "chrome_pgo_phase=0 is_cfi=false use_siso=false"
)


def run(*args, cwd=ROOT, attempts=1):
    print(">", *args)
    for attempt in range(attempts):
        try:
            subprocess.run(args, cwd=cwd, check=True)
            return
        except subprocess.CalledProcessError:
            if attempt + 1 == attempts:
                raise
            time.sleep(30)


def checkout(folder, url, revision):
    path = ROOT / folder
    run("git", "init", folder)
    run("git", "remote", "add", "origin", url, cwd=path)
    # CEF counts commits since the fork from master to form its version number.
    refs = ["master", "8127"] if folder == "cef" else ["--depth=1", revision]
    run("git", "fetch", "--no-tags", "origin", *refs, cwd=path, attempts=3)
    run("git", "checkout", "--detach", revision, cwd=path)
    print("Free GiB:", shutil.disk_usage(ROOT).free >> 30)


def sources():
    ROOT.mkdir()
    # Match a Windows checkout without Developer Mode. Some third-party repos
    # contain dangling Unix symlinks. Keep their Git contents as ordinary files,
    # including when gclient initialises a nested repository with its own config.
    os.environ.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.symlinks",
                      GIT_CONFIG_VALUE_0="false")
    run("git", "config", "--global", "core.longpaths", "true")
    run("git", "config", "--global", "core.autocrlf", "false")
    checkout("cef", "https://github.com/chromiumembedded/cef.git", CEF)
    compat = ast.literal_eval((ROOT / "cef/CHROMIUM_BUILD_COMPATIBILITY.txt").read_text())
    if compat["chromium_checkout"] != "refs/tags/" + VERSION.split("chromium-")[1]:
        raise ValueError("CEF expects a different Chromium")
    checkout("depot_tools", "https://chromium.googlesource.com/chromium/tools/depot_tools.git",
             compat["depot_tools_checkout"])
    run(TOOLS / "cipd_bin_setup.bat", cwd=TOOLS, attempts=3)
    run(TOOLS / "bootstrap/win_tools.bat", cwd=TOOLS, attempts=3)
    checkout("src", URL, CHROMIUM)
    solution = dict(managed=False, name="src", url=URL, deps_file="DEPS",
                    custom_vars=dict(checkout_pgo_profiles=False))
    (ROOT / ".gclient").write_text(f"solutions = {[solution]!r}\n")
    run(TOOLS / "gclient.bat", "sync", "--no-history", "--nohooks", "--jobs=6", attempts=3)
    (ROOT / "cef").rename(SRC / "cef")
    print("Sources ready. Free GiB:", shutil.disk_usage(ROOT).free >> 30)


def replace(path, before, after):
    file = SRC / path
    data = file.read_bytes()
    if data.count(before) != 1:
        raise ValueError(f"Review the patch for {path}")
    file.write_bytes(data.replace(before, after))


def generate():
    run("git", "apply", "-p0", "cef/patch/patches/runhooks.patch", cwd=SRC)
    # The hosted image can lag Chromium's preferred SDK. Use the kit already
    # installed with VS on the runner. Both scripts select the same version.
    kits = Path("C:/Program Files (x86)/Windows Kits/10")
    sdk = "10.0.28000.0"
    if not (kits / "Include" / sdk / "um/windows.h").exists():
        sdk = "10.0.26100.0"
        for path in ("build/vs_toolchain.py", "build/toolchain/win/setup_toolchain.py"):
            replace(path, b"SDK_VERSION = '10.0.28000.0'", b"SDK_VERSION = '10.0.26100.0'")
    run(TOOLS / "gclient.bat", "runhooks", attempts=2)
    replace("extensions/browser/manifest_v2_handler.cc",
            b"bool g_allow_mv2_for_testing = false;", b"bool g_allow_mv2_for_testing = true;")
    run(TOOLS / "python3.bat", "tools/gclient_hook.py", cwd=SRC / "cef")
    run(SRC / "third_party/ninja/ninja.exe", "-n", "--quiet", "cef:cefsimple_dll",
        "cef:bootstrap", "cef:bootstrapc", cwd=OUT)
    record = {
        "sdk": sdk, "msvc": os.environ["MSVC_VERSION"],
        "version": VERSION, "cef": CEF, "chromium": CHROMIUM,
        "depot_tools": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=TOOLS, text=True).strip(),
        "deps_sha256": hashlib.sha256((SRC / "DEPS").read_bytes()).hexdigest(),
        "args": (OUT / "args.gn").read_text(),
        "workflow_commit": os.environ["GITHUB_SHA"], "image": os.environ["ImageVersion"],
    }
    (ROOT / "build.json").write_text(json.dumps(record, indent=2))
    print(record)
    print("Generated. Free GiB:", shutil.disk_usage(ROOT).free >> 30)


def environment():
    os.environ.update(DEPOT_TOOLS_WIN_TOOLCHAIN="0", DEPOT_TOOLS_METRICS="0",
                      DEPOT_TOOLS_UPDATE="0", PYTHONIOENCODING="utf-8",
                      GYP_MSVS_VERSION="2026", GN_OUT_CONFIGS="Release_GN_x64",
                      GN_DEFINES=ARGS, PATH=str(TOOLS) + os.pathsep + os.environ["PATH"])


if __name__ == "__main__":
    environment()
    {"sources": sources, "generate": generate}[sys.argv[1]]()
