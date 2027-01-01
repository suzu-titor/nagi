"""Fetch just the Chromium revision CEF was built against."""
import ast
from pathlib import Path
import shutil
import subprocess

ROOT = Path("C:/nagi-cef")
CEF = "89004482e7003e635a6178275ac8c294c1512103"
CHROMIUM = "5ff9b21a37fbc784561076fb23670ae4694bb605"


def run(*args, cwd=ROOT):
    print(">", *args)
    subprocess.run(args, cwd=cwd, check=True)


def checkout(folder, url, revision, shallow=True):
    path = ROOT / folder
    run("git", "init", folder)
    run("git", "remote", "add", "origin", url, cwd=path)
    options = ["--depth=1"] if shallow else []
    run("git", "fetch", "--no-tags", *options, "origin", revision, cwd=path)
    run("git", "checkout", "--detach", revision, cwd=path)
    print("Free GiB:", shutil.disk_usage(ROOT).free >> 30)


if __name__ == "__main__":
    ROOT.mkdir()
    run("git", "config", "--global", "core.longpaths", "true")
    run("git", "config", "--global", "core.autocrlf", "false")
    checkout("cef", "https://github.com/chromiumembedded/cef.git", CEF, shallow=False)
    compat = ast.literal_eval((ROOT / "cef/CHROMIUM_BUILD_COMPATIBILITY.txt").read_text())
    print(compat)
    checkout("depot_tools", "https://chromium.googlesource.com/chromium/tools/depot_tools.git",
             compat["depot_tools_checkout"])
    checkout("src", "https://chromium.googlesource.com/chromium/src.git", CHROMIUM)
