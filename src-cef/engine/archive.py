"""Keep NTFS write times, hidden Ninja state and paths across Windows runners."""
import os
from pathlib import Path
import shutil
import sys

from source import ROOT, run


def archive(action, name):
    folder = Path(os.environ["ARCHIVE"]) / name
    file = folder / (name + ".zip")
    if action == "save":
        folder.mkdir()
        # Changes after generation live under out. Ship the much larger sources once.
        paths = ["src/out"] if name == "objects" else [
            "src", "depot_tools", ".gclient", "build.json", "-x!src/out"]
        run("7z", "a", "-tzip", "-snl", "-mx=1", "-mtc=on", "-v1900m", file, *paths)
    elif action == "load":
        ROOT.mkdir(exist_ok=True)
        run("7z", "x", "-y", str(file) + ".001")
        shutil.rmtree(folder)
    else:
        raise ValueError(action)
    print("Free GiB:", shutil.disk_usage(ROOT).free >> 30)


if __name__ == "__main__":
    archive(*sys.argv[1:])
