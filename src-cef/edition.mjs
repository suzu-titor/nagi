// One switch chooses between the unified build (replaces WebView2 Nagi) and the
// side-by-side trial edition (`NAGI_SIDE_BY_SIDE=1` or `--side-by-side`).
// One constant holds the visible product name for the build/packaging layer so a future
// rename (e.g. "Nagi" -> "Strata") is a single change here.
const UPDATER_BASE = "https://github.com/suzu-titor/nagi/releases/latest/download";

/** Visible name shown in installers, shortcuts, Add/Remove Programs, and Windows browser list. */
export const DISPLAY_NAME = "Nagi";

export function isSideBySide(argv = process.argv, env = process.env) {
  if (argv.includes("--side-by-side")) return true;
  const raw = (env.NAGI_SIDE_BY_SIDE ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function edition(argv = process.argv, env = process.env) {
  const sideBySide = isSideBySide(argv, env);
  const override = (env.NAGI_DISPLAY_NAME ?? "").trim();
  const displayName = override || (sideBySide ? `${DISPLAY_NAME} Chromium` : DISPLAY_NAME);
  if (!sideBySide) {
    return {
      sideBySide: false,
      name: "nagi",
      displayName,
      progId: "NagiHTML",
      identifier: "app.nagi.desktop",
      updaterList: "latest.json",
      cargoFeatures: [],
      tauriConfig: null,
    };
  }
  return {
    sideBySide: true,
    name: "nagi-chromium",
    displayName,
    progId: "NagiChromiumHTML",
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

/** Escapes a string for an NSIS `!define` double-quoted literal. */
function nsisEscape(value) {
  return value.replaceAll("$", "$$").replaceAll('"', '$\\"');
}

/** NSIS defines injected before `staging.nsh` so installers keep one visible name source. */
export function nsisDefines(ed) {
  return [
    `!define NAGI_DISPLAY_NAME "${nsisEscape(ed.displayName)}"`,
    `!define NAGI_PROG_ID "${nsisEscape(ed.progId)}"`,
    `!define NAGI_IS_SIDE_BY_SIDE "${ed.sideBySide ? "1" : "0"}"`,
  ].join("\n");
}
