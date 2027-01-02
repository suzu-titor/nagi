"""Keep NTFS write times, hidden Ninja state and paths across Windows runners."""
import os
from pathlib import Path
import shutil
import sys

from source import ROOT, run


# The pinned source archive contains Unix npm launchers pointing to ../package.
# 7-Zip rejects those links on Windows. Skip only those entries on restore,
# keeping the actual tools, .cmd shims and 7-Zip's link checks intact.
UNIX_BINS = {
    "chromium-bidi": (
        "acorn browsers eslint eslint-config-prettier json5 napi-postinstall "
        "node-which prettier resolve rollup semver tsc tsserver"
    ),
    "devtools-frontend/src": (
        "acorn baseline-browser-mapping browsers browserslist cssesc esbuild eslint "
        "flat js-yaml jsesc json5 karma license-checker lit-analyzer mime mkdirp "
        "mocha nanoid nopt parser resolve rimraf semver stylelint svgo tsc tsserver "
        "update-browserslist-db uuid wca web-component-analyzer which"
    ),
}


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
        skip = [
            f"-x!src/third_party/{package}/node_modules/.bin/{tool}"
            for package, tools in UNIX_BINS.items()
            for tool in tools.split()
        ] if name == "sources" else []
        run("7z", "x", "-y", *skip, str(file) + ".001")
        shutil.rmtree(folder)
    else:
        raise ValueError(action)
    print("Free GiB:", shutil.disk_usage(ROOT).free >> 30)


if __name__ == "__main__":
    archive(*sys.argv[1:])
