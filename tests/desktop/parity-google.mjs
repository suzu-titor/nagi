// Loads Google's sign-in page once, with no account and nothing typed, and writes down
// what the page shows and which user agent and client hints Nagi sends.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { part } from "./part.mjs";

part("parity google", async ({ run, ui, step }) => {
  await step("Google's sign-in page is opened once", async () => {
    await run.start({ agent: false, online: true });
    await run.app.openSample();
    await ui.page().locator("#nagi-address").waitFor();
    await ui.address().fill("https://accounts.google.com/");
    await ui.address().press("Enter");
    const web = await run.app.page(
      (p) => p.url().includes("accounts.google.com"),
      "Google's sign-in page",
    );
    await web.waitForLoadState("domcontentloaded");
    const seen = await web.evaluate(async () => {
      const hints = navigator.userAgentData
        ? {
            brands: navigator.userAgentData.brands,
            mobile: navigator.userAgentData.mobile,
            platform: navigator.userAgentData.platform,
            high: await navigator.userAgentData.getHighEntropyValues([
              "architecture",
              "bitness",
              "fullVersionList",
              "model",
              "platformVersion",
              "uaFullVersion",
            ]),
          }
        : null;
      return {
        title: document.title,
        url: location.href,
        text: document.body?.textContent?.slice(0, 800) ?? "",
        userAgent: navigator.userAgent,
        hints,
      };
    });
    const file = join(run.output, "google-signin.json");
    writeFileSync(file, JSON.stringify(seen, null, 2));
    console.log("google title:", seen.title);
    console.log("google url:", seen.url);
    console.log("google text:", seen.text.replace(/\s+/g, " ").slice(0, 400));
    console.log("google ua:", seen.userAgent);
    console.log("google hints:", JSON.stringify(seen.hints));
  });
});
