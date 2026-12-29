import assert from "node:assert/strict";
import { part } from "./part.mjs";

part("dialogs", async ({ run, docs, ui, step }) => {
  await step("sites wait for a real decision", async () => {
    await run.start({ agent: true });
    await ui.openSample();
    await ui.go(docs.guide);
    const page = await run.app.page((p) => p.url() === docs.guide, "guide");
    for (const accept of [false, true]) {
      const seen = [];
      const answer = async (dialog) => {
        seen.push(dialog.type());
        if (accept) await dialog.accept(dialog.type() === "prompt" ? "typed" : undefined);
        else await dialog.dismiss();
      };
      page.on("dialog", answer);
      const result = await page.evaluate(() => {
        alert("Notice");
        return [!!confirm("Continue?"), prompt("Name")];
      });
      page.off("dialog", answer);
      assert.deepEqual(
        { seen, result },
        {
          seen: ["alert", "confirm", "prompt"],
          result: [accept, accept ? "typed" : null],
        },
      );
    }
  });
});
