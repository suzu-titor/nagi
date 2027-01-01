// Printing a page to a PDF, and the engine's own print window.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { targets } from "./engine.mjs";
import { paritySite } from "./parity-site.mjs";
import { part } from "./part.mjs";

part("parity print", async ({ run, ui, step }) => {
  const site = await paritySite();
  try {
    await step("a page can be written to a PDF", async () => {
      await run.start({ agent: false });
      await run.app.openSample();
      await ui.page().locator("#nagi-address").waitFor();
      const web = await ui.go(site.at("/print"));
      const session = await web.context().newCDPSession(web);
      const printed = await session.send("Page.printToPDF", {
        printBackground: true,
        preferCSSPageSize: true,
      });
      const bytes = Buffer.from(printed.data, "base64");
      const file = join(run.output, "page.pdf");
      writeFileSync(file, bytes);
      assert.equal(bytes.subarray(0, 4).toString(), "%PDF", "the file is a PDF");
      assert.ok(bytes.length > 200, `the PDF is ${bytes.length} bytes`);
    });

    await step("printing asks how, and can be called off", async () => {
      const web = await run.app.page((p) => p.url() === site.at("/print"), "the print page");
      const session = await web.context().newCDPSession(web);
      session
        .send("Runtime.evaluate", {
          expression: "setTimeout(() => print(), 50)",
          userGesture: true,
        })
        .catch(() => {});
      const asked = await until(async () => {
        const folder = join(run.data, "pages");
        const port = new URL(
          (await targets(folder)).find((t) => t.url === site.at("/print")).webSocketDebuggerUrl,
        ).host;
        const all = await (await fetch(`http://${port}/json/list`)).json();
        return all.find((t) => /^(chrome|edge):\/\/print/.test(t.url));
      }, "the print window");
      console.log("print:", asked.type, asked.url);
      const host = new URL(asked.webSocketDebuggerUrl).host;
      await fetch(`http://${host}/json/close/${asked.id}`);
    });

    await step("a PDF opens in the engine's own viewer", async () => {
      const web = await ui.go(site.at("/note.pdf"));
      await until(
        () =>
          web.evaluate(
            () =>
              document.contentType === "application/pdf" ||
              !!document.querySelector("embed, pdf-viewer, iframe"),
          ),
        "the PDF viewer",
      );
    });
  } finally {
    site.close();
  }
});
