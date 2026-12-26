// Microsoft SmartScreen settings, process arguments and shared pages environment
// across tabs and side-rail apps. Runs completely offline against local pages.
import assert from "node:assert/strict";
import { powershell, until } from "./app.mjs";
import { part } from "./part.mjs";

/** Main browser processes of this run's WebView2 environments, told apart by data folder. */
async function browserLines(data) {
  const filter = `"Name='msedgewebview2.exe'"`;
  const script = `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter ${filter} |
    Where-Object { $_.CommandLine -like '*${data}*' -and $_.CommandLine -notlike '*--type=*' } |
    ForEach-Object { $_.CommandLine })`;
  const parsed = JSON.parse((await powershell(["-Command", script])) || "[]");
  if (!parsed) return [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

const byFolder = (lines, sub) =>
  lines.find((line) => line.toLowerCase().includes(`\\${sub}\\ebwebview`));

part("smartscreen", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const load = () => run.app.invoke("settings_load");
  const startup = () => run.app.invoke("app_startup");
  const openPrivacy = async () => {
    await page().keyboard.press("Control+,");
    const sheet = page().getByRole("dialog", { name: "Settings" });
    await sheet.waitFor();
    await sheet
      .getByRole("navigation", { name: "Settings categories" })
      .getByRole("button", { name: "Privacy" })
      .click();
    return sheet;
  };

  await step(
    "starts with SmartScreen on for pages and apps, and off for the interface",
    async () => {
      await run.start({ agent: false });
      assert.equal((await startup()).smartScreenActive, true);
      await ui.openSample();
      await ui.go(docs.guide);

      // An app in the side rail shares data/pages with tabs; both must open without 0x8007139F.
      await ui.button("Add an app").click();
      await page().getByRole("textbox", { name: "Web address" }).fill(docs.ferry);
      await page().getByRole("textbox", { name: "Web address" }).press("Enter");
      await run.app.page((p) => p.url() === docs.ferry, "the side-rail app page");

      const lines = await browserLines(run.data);
      const uiLine = byFolder(lines, "ui");
      const pagesLine = byFolder(lines, "pages");
      assert.ok(uiLine, "found the interface WebView2 process");
      assert.ok(pagesLine, "found the pages WebView2 process");
      assert.match(uiLine, /msSmartScreenProtection/, "the interface turns SmartScreen off");
      assert.doesNotMatch(
        pagesLine,
        /msSmartScreenProtection/,
        "tabs and apps keep SmartScreen on by default",
      );
    },
  );

  await step(
    "turning dangerous site warnings off asks for a restart and takes effect",
    async () => {
      const sheet = await openPrivacy();
      const toggle = sheet.getByRole("switch", {
        name: "Warn about dangerous sites and downloads",
      });
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"), "true");
      assert.equal(await sheet.getByRole("button", { name: "Restart now" }).count(), 0);

      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-checked"), "false");
      await sheet.getByRole("button", { name: "Restart now" }).waitFor();
      await until(async () => (await load()).privacy?.smartScreen === false, "setting saved off");
      await run.shot("privacy-off-restart");

      await run.close();
      await run.start({ agent: false });
      assert.equal((await startup()).smartScreenActive, false);
      if (
        await page()
          .locator(".gr")
          .isVisible()
          .catch(() => false)
      ) {
        await ui.openProject("Harbour tides");
      }
      await ui.go(docs.guide);

      // Re-open the side-rail app after restart to confirm shared data/pages args still match.
      await page().locator(".ap-app").first().click();
      await run.app.page((p) => p.url() === docs.ferry, "the app page after restart");

      const lines = await browserLines(run.data);
      const pagesLine = byFolder(lines, "pages");
      assert.ok(pagesLine, "found the pages WebView2 process after restart");
      assert.match(
        pagesLine,
        /msSmartScreenProtection/,
        "pages disable SmartScreen after turning the setting off and restarting",
      );
    },
  );

  await step(
    "turning dangerous site warnings back on restores SmartScreen after restart",
    async () => {
      const sheet = await openPrivacy();
      const toggle = sheet.getByRole("switch", {
        name: "Warn about dangerous sites and downloads",
      });
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"), "false");

      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-checked"), "true");
      await sheet.getByRole("button", { name: "Restart now" }).waitFor();
      await until(async () => (await load()).privacy?.smartScreen === true, "setting saved on");

      await run.close();
      await run.start({ agent: false });
      assert.equal((await startup()).smartScreenActive, true);
      if (
        await page()
          .locator(".gr")
          .isVisible()
          .catch(() => false)
      ) {
        await ui.openProject("Harbour tides");
      }
      await ui.go(docs.guide);

      const lines = await browserLines(run.data);
      const pagesLine = byFolder(lines, "pages");
      assert.ok(pagesLine, "found the pages WebView2 process after second restart");
      assert.doesNotMatch(
        pagesLine,
        /msSmartScreenProtection/,
        "pages re-enable SmartScreen after turning the setting back on",
      );
    },
  );
});
