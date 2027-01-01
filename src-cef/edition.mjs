// One switch chooses between the unified Nagi build (replaces WebView2 Nagi) and the
// side-by-side trial edition (`NAGI_SIDE_BY_SIDE=1` or `--side-by-side`).
const UPDATER_BASE = "https://github.com/suzu-titor/nagi/releases/latest/download";

export function isSideBySide(argv = process.argv, env = process.env) {
  if (argv.includes("--side-by-side")) return true;
  const raw = (env.NAGI_SIDE_BY_SIDE ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function edition(argv = process.argv, env = process.env) {
  if (!isSideBySide(argv, env)) {
    return {
      sideBySide: false,
      name: "nagi",
      identifier: "app.nagi.desktop",
      updaterList: "latest.json",
      cargoFeatures: [],
      tauriConfig: null,
    };
  }
  return {
    sideBySide: true,
    name: "nagi-chromium",
    identifier: "app.nagi.chromium",
    updaterList: "latest-chromium.json",
    cargoFeatures: ["side-by-side"],
    tauriConfig: {
      productName: "nagi-chromium",
      mainBinaryName: "nagi-chromium",
      identifier: "app.nagi.chromium",
      bundle: {
        windows: {
          nsis: {
            installerHooks: "./hooks-side-by-side.nsh",
          },
        },
      },
      plugins: {
        updater: {
          endpoints: [`${UPDATER_BASE}/latest-chromium.json`],
        },
      },
    },
  };
}
