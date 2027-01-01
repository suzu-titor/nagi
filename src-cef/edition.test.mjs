import assert from "node:assert/strict";
import test from "node:test";
import { DISPLAY_NAME, edition, isSideBySide, nsisDefines } from "./edition.mjs";

test("default Chromium build takes Nagi's unified identity", () => {
  const ed = edition(["node", "build.mjs"], {});
  assert.equal(ed.sideBySide, false);
  assert.equal(ed.name, "nagi");
  assert.equal(ed.displayName, DISPLAY_NAME);
  assert.equal(ed.progId, "NagiHTML");
  assert.equal(ed.identifier, "app.nagi.desktop");
  assert.equal(ed.updaterList, "latest.json");
  assert.deepEqual(ed.cargoFeatures, []);
  assert.equal(ed.tauriConfig, null);
});

test("NAGI_DISPLAY_NAME changes only the visible name while keeping stable Windows ids", () => {
  const ed = edition(["node", "build.mjs"], { NAGI_DISPLAY_NAME: "Strata" });
  assert.equal(ed.displayName, "Strata");
  assert.equal(ed.name, "nagi");
  assert.equal(ed.identifier, "app.nagi.desktop");
  assert.equal(ed.progId, "NagiHTML");
  assert.equal(ed.updaterList, "latest.json");
  const defines = nsisDefines(ed);
  assert.match(defines, /!define NAGI_DISPLAY_NAME "Strata"/);
  assert.match(defines, /!define NAGI_PROG_ID "NagiHTML"/);
  assert.match(defines, /!define NAGI_IS_SIDE_BY_SIDE "0"/);
});

test("NAGI_SIDE_BY_SIDE=1 or --side-by-side selects the side-by-side trial edition", () => {
  for (const [argv, env] of [
    [["node", "build.mjs"], { NAGI_SIDE_BY_SIDE: "1" }],
    [["node", "build.mjs"], { NAGI_SIDE_BY_SIDE: "true" }],
    [["node", "build.mjs", "--side-by-side"], {}],
  ]) {
    assert.equal(isSideBySide(argv, env), true);
    const ed = edition(argv, env);
    assert.equal(ed.sideBySide, true);
    assert.equal(ed.name, "nagi-chromium");
    assert.equal(ed.displayName, `${DISPLAY_NAME} Chromium`);
    assert.equal(ed.progId, "NagiChromiumHTML");
    assert.equal(ed.identifier, "app.nagi.chromium");
    assert.equal(ed.updaterList, "latest-chromium.json");
    assert.deepEqual(ed.cargoFeatures, ["side-by-side"]);
    assert.equal(ed.tauriConfig.productName, "nagi-chromium");
    assert.equal(ed.tauriConfig.mainBinaryName, "nagi-chromium");
    assert.equal(ed.tauriConfig.identifier, "app.nagi.chromium");
    assert.ok(ed.tauriConfig.plugins.updater.endpoints[0].endsWith("/latest-chromium.json"));
    assert.equal(ed.tauriConfig.bundle.windows.nsis.installerHooks, "./hooks-side-by-side.nsh");
  }
});
