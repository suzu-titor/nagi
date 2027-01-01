// Permissions, notifications, a password prompt, and a certificate nobody trusts.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { paritySite } from "./parity-site.mjs";
import { part } from "./part.mjs";

part("parity ask", async ({ run, ui, step }) => {
  const site = await paritySite();
  const page = () => ui.page();
  try {
    await step("a site asking to notify is given Allow and Deny", async () => {
      await run.start({ agent: false });
      await run.app.openSample();
      await ui.page().locator("#nagi-address").waitFor();
      await ui.go(site.at("/notify"));
      const web = await run.app.page((p) => p.url() === site.at("/notify"), "the notify page");
      await web.locator("#ask").click();
      await page().getByRole("button", { name: /allow/i }).waitFor({ timeout: 8_000 });
      await page()
        .getByRole("button", { name: /deny|block|don't allow|do not allow/i })
        .waitFor({ timeout: 4_000 });
      await page()
        .getByRole("button", { name: /allow once|allow/i })
        .first()
        .click();
      await until(
        async () => (await web.locator("#state").textContent()) === "granted",
        "notifications allowed",
      );
    });

    await step("a granted site can make a notification", async () => {
      const web = await run.app.page((p) => p.url() === site.at("/notify"), "the notify page");
      const shown = await web.evaluate(async () => {
        const notice = new Notification("Harbour", { body: "High water" });
        await new Promise((done) => setTimeout(done, 300));
        notice.close();
        return Notification.permission;
      });
      assert.equal(shown, "granted");
    });

    await step("a site asking where the person is can be refused", async () => {
      await ui.go(site.at("/where"));
      const web = await run.app.page((p) => p.url() === site.at("/where"), "the where page");
      await web.locator("#ask").click();
      await page()
        .getByRole("button", { name: /don't allow|deny|block/i })
        .waitFor({
          timeout: 8_000,
        });
      await page()
        .getByRole("button", { name: /don't allow|deny|block/i })
        .first()
        .click();
      await until(async () => {
        const said = await web.locator("#state").textContent();
        return said && said !== "";
      }, "the refusal to reach the page");
    });

    await step("a site that asks for a password is not called broken", async () => {
      await ui.address().fill(site.at("/locked"));
      await ui.address().press("Enter");
      await until(() => site.asked.includes("/locked"), "the site to be asked");
      await sleep(1500);
      const alert = page().locator(".browser-pane [role=alert]");
      assert.equal(await alert.count(), 0, await alert.allInnerTexts().then(String));
    });

    await step(
      "a certificate nobody trusts holds the page back, and can be opened anyway",
      async () => {
        await ui.address().fill(`${site.secure}/secret`);
        await ui.address().press("Enter");
        const alert = page().locator(".browser-pane [role=alert]");
        await alert.waitFor({ timeout: 15_000 });
        const said = await alert.innerText();
        console.log("certificate:", said.replace(/\s+/g, " "));
        assert.match(said, /certificate|trust|secure/i);
        await page().getByRole("button", { name: "Open it anyway" }).click();
        const web = await until(async () => {
          const pages = await run.app.pagesNow();
          return pages.find((p) => p.url().startsWith(site.secure));
        }, "the page after going on");
        await web.getByRole("heading", { name: "Harbour secret" }).waitFor({ timeout: 10_000 });
      },
    );

    await step(
      "a site that asks for a client certificate is met without a stored badge",
      async () => {
        await ui.address().fill(`${site.badge}/`);
        await ui.address().press("Enter");
        await sleep(2000);
        const alert = page().locator(".browser-pane [role=alert]");
        const said = (await alert.count()) ? await alert.innerText() : "";
        const pages = await run.app.pagesNow();
        const shown = pages.map((p) => p.url()).join(" ");
        console.log(
          "client cert:",
          said.replace(/\s+/g, " "),
          shown,
          JSON.stringify(site.askedCert),
        );
      },
    );
  } finally {
    site.close();
  }
});
