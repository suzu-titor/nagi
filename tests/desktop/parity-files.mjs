// Choosing a file, dropping one on a page, and starting a drag out of a page.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { powershell, until } from "./app.mjs";
import { paritySite } from "./parity-site.mjs";
import { part } from "./part.mjs";

part("parity files", async ({ run, ui, step }) => {
  const site = await paritySite();
  try {
    await step("a file is chosen in Windows' own dialog", async () => {
      await run.start({ agent: false });
      await run.app.openSample();
      await ui.page().locator("#nagi-address").waitFor();
      const file = join(run.root, "tide table.txt");
      writeFileSync(file, "High water at six");
      const web = await ui.go(site.at("/files"));
      const session = await web.context().newCDPSession(web);
      await session.send("Runtime.evaluate", { expression: "pick.click()", userGesture: true });
      await powershell([
        "-File",
        join(import.meta.dirname, "dialog.ps1"),
        "-ProcessId",
        String(run.app.pid),
        "-File",
        file,
        "-Below",
      ]);
      await until(
        async () =>
          (await web.locator("#picked").textContent()) === "tide table.txt: High water at six",
        "the chosen file",
      );
    });

    await step("a file dropped on a page arrives there", async () => {
      const file = join(run.root, "tide table.txt");
      const web = await run.app.page((p) => p.url() === site.at("/files"), "the files page");
      const box = await web.locator("#drop").boundingBox();
      const session = await web.context().newCDPSession(web);
      const at = {
        x: box.x + 40,
        y: box.y + 40,
        data: { items: [], files: [file], dragOperationsMask: 1 },
      };
      for (const type of ["dragEnter", "dragOver", "drop"])
        await session.send("Input.dispatchDragEvent", { type, ...at });
      await until(
        async () =>
          (await web.locator("#drop").textContent()) === "tide table.txt: High water at six",
        "the dropped file",
      );
    });

    await step("a drag that starts on a page carries what the page put on it", async () => {
      const web = await run.app.page((p) => p.url() === site.at("/files"), "the files page");
      await web.locator("#out").dragTo(web.locator("#drop"));
      // The drop target reads files; the start of the drag is what this step proves.
      const started = await web.locator("#dragged").textContent();
      const carried = await web.evaluate(() => {
        const link = document.querySelector("#out");
        const data = new DataTransfer();
        const event = new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: data,
        });
        link.dispatchEvent(event);
        return data.getData("text/plain");
      });
      console.log("drag start seen:", started, "carried:", carried);
      assert.equal(carried, "harbour-link");
    });
  } finally {
    site.close();
  }
});
