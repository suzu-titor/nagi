// The tree a screen reader reads, IME composition, and picture-in-picture.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { paritySite } from "./parity-site.mjs";

part("parity input", async ({ run, ui, step }) => {
  const site = await paritySite();
  try {
    await step("a page's heading is in the accessibility tree", async () => {
      await run.start({ agent: false });
      const web = await ui.go(site.at("/tree"));
      const session = await web.context().newCDPSession(web);
      await session.send("Accessibility.enable");
      const tree = await session.send("Accessibility.getFullAXTree");
      const names = (tree.nodes ?? [])
        .map((node) => node.name?.value)
        .filter(Boolean);
      console.log("ax names:", names.slice(0, 20).join(" | "));
      assert.ok(
        names.some((name) => name === "Harbour tree"),
        "the heading is missing from the tree",
      );
      assert.ok(
        names.some((name) => /paragraph a reader can find/i.test(name)),
        "the paragraph is missing from the tree",
      );
    });

    await step("IME composition writes Japanese into a field", async () => {
      const web = await ui.go(site.at("/ime"));
      await web.locator("#field").click();
      const session = await web.context().newCDPSession(web);
      await session.send("Input.imeSetComposition", {
        text: "にほん",
        selectionStart: 3,
        selectionEnd: 3,
      });
      await session.send("Input.insertText", { text: "日本" });
      await until(
        async () => (await web.locator("#field").inputValue()) === "日本",
        "the committed IME text",
      );
    });

    await step("a playing video can enter picture-in-picture", async () => {
      const web = await ui.go(site.at("/pip"));
      await until(
        () => web.evaluate(() => document.querySelector("#clip")?.readyState >= 2),
        "the video to be ready",
      );
      const able = await web.evaluate(() => document.pictureInPictureEnabled);
      assert.equal(able, true, "picture-in-picture is not offered");
      const session = await web.context().newCDPSession(web);
      await session.send("Runtime.evaluate", {
        expression: "document.querySelector('#clip').requestPictureInPicture()",
        userGesture: true,
        awaitPromise: true,
      });
      await until(
        () => web.evaluate(() => document.pictureInPictureElement?.id === "clip"),
        "the video in picture-in-picture",
      );
      await web.evaluate(() => document.exitPictureInPicture());
    });
  } finally {
    site.close();
  }
});
