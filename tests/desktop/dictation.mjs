// Run with NAGI_SPEECH_TEST pointing to base.bin and the synthetic garden test.wav.
// Replace getUserMedia before pressing the button. Never open an actual device.
import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

part("dictation", async ({ run, ui, step }) => {
  const fixtures = process.env.NAGI_SPEECH_TEST;
  await step("decline the download without touching the draft", async () => {
    await run.start();
    await ui.openSample();
    await ui.layout("Research").click();
    const page = ui.page();
    const box = page.getByRole("textbox", { name: "Your question" });
    await box.fill("Today");
    await box.press("Control+Shift+m");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    assert.equal(await box.inputValue(), "Today");
    assert.equal(await run.app.invoke("dictation_model"), false);
  });
  if (!fixtures) return;
  await step("recognise synthetic speech and keep the question unsent", async () => {
    copyFileSync(join(fixtures, "base.bin"), join(run.data, "ggml-base-q5_1.bin"));
    const page = ui.page();
    await page.evaluate(
      async (data) => {
        const audio = new AudioContext();
        const wav = await audio.decodeAudioData(
          Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
        );
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          value: async () => {
            const out = audio.createMediaStreamDestination();
            const source = audio.createBufferSource();
            source.buffer = wav;
            source.connect(out);
            window.testTrack = out.stream.getAudioTracks()[0];
            await audio.resume();
            source.start(audio.currentTime + 0.5);
            return out.stream;
          },
        });
      },
      readFileSync(join(fixtures, "test.wav")).toString("base64"),
    );
    const box = page.getByRole("textbox", { name: "Your question" });
    await box.press("End");
    await page.locator(".rs-question-box .dictate").click();
    await until(async () => /garden/i.test(await box.inputValue()), "garden transcript", 60000);
    await box.press("Escape");
    assert.equal(await page.evaluate(() => window.testTrack.readyState), "ended");
    assert.match(await box.inputValue(), /^Today /);
    assert.equal(run.agent("run").length, 0);
    await run.shot("unsent question");
    await run.app.invoke("dictation_delete");
    assert.equal(await run.app.invoke("dictation_model"), false);
  });
});
