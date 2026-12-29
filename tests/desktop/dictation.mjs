// Dictation, with a sound file in place of the microphone. No real device is ever opened.
// Set NAGI_SPEECH_TEST to a folder with base.bin, the speech model, and test.wav, made-up
// speech about a garden. Without it only what needs neither is tested.
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

const fixtures = process.env.NAGI_SPEECH_TEST;
const sound = fixtures && join(fixtures, "test.wav");
const browser = [
  "--use-fake-device-for-media-stream",
  sound && `--use-file-for-fake-audio-capture="${sound}"`,
]
  .filter(Boolean)
  .join(" ");

part("dictation", async ({ run, docs, ui, step }) => {
  const page = () => ui.page();
  const question = () => page().getByRole("textbox", { name: "Your question" });
  const microphone = (name = "Dictate") => page().getByRole("button", { name, exact: true });
  const gardens = async (box) => (await box.inputValue()).match(/garden/gi)?.length ?? 0;
  const tracks = () => page().evaluate(() => window.testTracks.map((t) => t.readyState));
  /** Notes each microphone that Nagi opens, to see it closed again. */
  const watch = () =>
    page().evaluate(() => {
      window.testTracks = [];
      const devices = navigator.mediaDevices;
      const open = devices.getUserMedia.bind(devices);
      devices.getUserMedia = async (wish) => {
        const stream = await open(wish);
        window.testTracks.push(...stream.getTracks());
        return stream;
      };
    });
  const off = async () => {
    await microphone().first().waitFor({ timeout: 60_000 });
    const all = await tracks();
    assert.ok(all.length > 0 && all.every((state) => state === "ended"), String(all));
  };

  await step("asks before the download, and a no changes nothing", async () => {
    await run.start({ browser });
    await ui.openSample();
    await ui.layout("Research").click();
    await question().fill("Today");
    await question().press("Control+Shift+m");
    const dialog = page().getByRole("dialog", { name: "Download the speech model?" });
    await dialog.getByText("60 MB").waitFor();
    await run.shot("before the download");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await question().inputValue(), "Today");
    assert.equal(await run.app.invoke("dictation_model"), false);
  });

  if (fixtures) {
    await step("writes what it hears into the question of Research, unsent", async () => {
      copyFileSync(join(fixtures, "base.bin"), join(run.data, "ggml-base-q5_1.bin"));
      await watch();
      await question().press("End");
      await question().press("Control+Shift+m");
      await microphone("Stop dictation").waitFor();
      await until(async () => (await gardens(question())) > 0, "the words", 60_000);
      await run.shot("listening in Research");
      await question().press("Escape");
      await off();
      assert.match(await question().inputValue(), /^Today /);
      assert.equal(run.agent("run").length, 0);
    });

    // The first words make the conversation, which must not end the dictation.
    for (const place of ["Browse", "Build", "another mode"]) {
      await step(`goes on from phrase to phrase in ${place}`, async () => {
        if (place === "another mode") {
          await ui.layout("Browse").click();
          await page().locator('[data-mode-name="Study"]').click();
          await page().locator('[data-mode-name="Study"][aria-current]').waitFor();
        } else await ui.layout(place).click();
        await ui.showConversation();
        const box = ui.composer().locator("textarea").last();
        await ui.composer().getByRole("button", { name: "Dictate", exact: true }).click();
        await until(async () => (await gardens(box)) > 1, "a second phrase", 60_000);
        await run.shot(`listening in ${place}`);
        await ui.composer().getByRole("button", { name: "Stop dictation" }).click();
        await off();
        assert.equal(run.agent("run").length, 0);
      });
    }

    await step("turns the microphone off when the window is minimized", async () => {
      await ui.composer().getByRole("button", { name: "Dictate", exact: true }).click();
      await microphone("Stop dictation").waitFor();
      await run.app.invoke("frame_action", { action: "minimize" });
      await until(async () => (await tracks()).every((s) => s === "ended"), "silence", 10_000);
      await run.app.resize(1280, 800);
    });
  }

  await step("gives websites nothing", async () => {
    const web = await ui.go(docs.ferry);
    const state = await web.evaluate(
      async () => (await navigator.permissions.query({ name: "microphone" })).state,
    );
    assert.equal(state, "prompt");
  });

  await step("can be deleted and turned off", async () => {
    const settings = await ui.settings("AI and agents");
    if (fixtures) {
      await settings.getByRole("button", { name: "Delete", exact: true }).click();
      await settings.getByRole("button", { name: "Download", exact: true }).waitFor();
      assert.equal(await run.app.invoke("dictation_model"), false);
    }
    await ui.choose("AI and agents", "Spoken language", "French");
    await ui.setSwitch("AI and agents", "Dictate messages", false);
    await run.shot("Settings");
    await ui.closeSettings();
    await ui.showConversation();
    assert.equal(await microphone().count(), 0);
    const saved = await run.app.invoke("settings_load");
    assert.deepEqual(saved.dictation, { on: false, language: "fr" });
  });
});
