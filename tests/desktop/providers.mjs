// Assistant onboarding with made-up CLI shims covering every state:
// signed in, signed out -> Connect in a window of its own, missing, broken, and slow.
// Never signs in or installs anything real on this computer.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

function makeFakeClis(root, { slowGemini = false } = {}) {
  const bin = join(root, slowGemini ? "fake-bin-slow" : "fake-bin");
  mkdirSync(bin, { recursive: true });
  const flag = join(bin, "codex-logged-in.flag");
  rmSync(flag, { force: true });

  // 1. Signed in: Claude Code
  writeFileSync(
    join(bin, "claude.cmd"),
    [
      "@echo off",
      'if "%1"=="--version" (echo 2.1.0 (Claude Code^) & exit /b 0)',
      'if "%1"=="auth" (echo {"loggedIn":true,"email":"tester@example.invalid","subscriptionType":"pro"} & exit /b 0)',
      "exit /b 0",
    ].join("\r\n"),
  );

  // 2. Signed out. Codex signs in in messages: it gives the page, and says when it is done. This
  // one is done when the test says so, and never reaches a real account.
  const server = join(bin, "codex-server.mjs");
  writeFileSync(
    server,
    `import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [flag, done] = process.argv.slice(2);
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: { userAgent: "simulated" } });
  if (method !== "account/login/start" || params.type !== "chatgpt") return;
  const authUrl = "https://auth.openai.com/oauth/authorize?simulated=1";
  send({ id, result: { type: "chatgpt", loginId: "one", authUrl } });
  setInterval(() => {
    if (!existsSync(done) || existsSync(flag)) return;
    writeFileSync(flag, "ok");
    send({ method: "account/login/completed", params: { loginId: "one", success: true, error: null } });
  }, 100);
}).on("close", () => process.exit(0));
`,
  );
  const done = join(bin, "person-is-done.flag");
  rmSync(done, { force: true });
  writeFileSync(
    join(bin, "codex.cmd"),
    [
      "@echo off",
      'if "%1"=="--version" (echo codex-cli 0.50.0 & exit /b 0)',
      'if "%1"=="login" if "%2"=="status" (',
      `  if exist "${flag}" (echo Logged in as codex@example.invalid & exit /b 0)`,
      "  echo Not logged in & exit /b 1",
      ")",
      `if "%1"=="app-server" ("${process.execPath}" "${server}" "${flag}" "${done}" & exit /b 0)`,
      "exit /b 0",
    ].join("\r\n"),
  );

  // 3. Missing: grok is intentionally NOT created in bin/

  // 4. Broken or Slow: agy (Gemini)
  if (slowGemini) {
    writeFileSync(
      join(bin, "agy.cmd"),
      ["@echo off", "ping -n 12 127.0.0.1 >nul", "echo 1.0.0", "exit /b 0"].join("\r\n"),
    );
  } else {
    writeFileSync(
      join(bin, "agy.cmd"),
      ["@echo off", "echo simulated binary crash 1>&2", "exit /b 1"].join("\r\n"),
    );
  }

  // Keep System32 so cmd.exe / ping.exe work, but isolate from any real developer CLIs on the PC.
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const path = `${bin};${sysRoot}\\System32;${sysRoot}`;
  return { env: { PATH: path, Path: path }, done };
}

part("providers", async ({ run, ui, step }) => {
  const page = () => ui.page();
  let personIsDone;

  await step("detects signed-in, signed-out, missing, and broken states cleanly", async () => {
    const { env, done } = makeFakeClis(run.root);
    personIsDone = () => writeFileSync(done, "ok");
    await run.start({ env, welcome: true });
    await page()
      .getByRole("heading", { level: 1, name: "Ask, research and build in one place" })
      .waitFor();
    await ui.button("Begin").click();
    await page().getByRole("heading", { level: 1, name: "Connect an assistant" }).waitFor();
    await page().locator(".pr-rows").waitFor();

    // 1. Signed in (Claude Code)
    const claude = page().locator('[data-provider="claude"]');
    assert.equal(await claude.getAttribute("data-state"), "connected");
    await claude.getByText("tester@example.invalid, Claude Pro", { exact: false }).waitFor();

    // 2. Signed out (Codex)
    const codex = page().locator('[data-provider="codex"]');
    assert.equal(await codex.getAttribute("data-state"), "connect");
    await codex.getByRole("button", { name: "Connect", exact: true }).waitFor();

    // 3. Missing (Grok): Install shows official command first without running it
    const grok = page().locator('[data-provider="grok"]');
    assert.equal(await grok.getAttribute("data-state"), "setup_required");
    await grok.getByRole("button", { name: "Install", exact: true }).click();
    await grok.getByText("irm https://x.ai/cli/install.ps1 | iex").waitFor();
    await grok.getByText(/without administrator rights/i).waitFor();
    await grok.getByRole("button", { name: "Cancel", exact: true }).click();

    // 4. Broken (Gemini)
    const gemini = page().locator('[data-provider="gemini"]');
    assert.equal(await gemini.getAttribute("data-state"), "unavailable");
    await run.shot("providers-all-states");
  });

  await step("Connect opens the sign-in page in a window, and Nagi notices the end", async () => {
    const codex = page().locator('[data-provider="codex"]');
    const windows = async () =>
      (await run.app.pages()).filter((one) => /auth\.openai\.com|chrome-error/.test(one.url()))
        .length;
    await codex.getByRole("button", { name: "Connect", exact: true }).click();
    await codex.getByText(/A window opened for signing in/).waitFor({ timeout: 20_000 });
    await until(async () => (await windows()) === 1, "the sign-in window");
    assert.equal(await codex.locator(".xterm").count(), 0, "no terminal");
    await run.shot("providers-signing-in");
    personIsDone();
    await until(
      async () => (await codex.getAttribute("data-state")) === "connected",
      "Codex to become connected after the sign-in",
      20_000,
    );
    await until(async () => (await windows()) === 0, "the sign-in window to close by itself");
    await codex.getByText("codex@example.invalid", { exact: false }).waitFor();
    // Now two assistants are connected: choose Codex as default.
    await codex.getByRole("button", { name: "Set as default", exact: true }).click();
    await until(
      async () => (await run.app.invoke("settings_load")).ai?.buildProvider === "codex",
      "usual assistant saved as codex",
    );
    await run.shot("providers-connected-two");

    // Same shared component in Settings reflects both connected assistants.
    await ui.button("Skip all").click();
    await page().locator(".gr:not(.wl), .sh").first().waitFor();
    const aiSection = await ui.settings("AI and agents");
    await aiSection.locator('[data-provider="claude"][data-state="connected"]').waitFor();
    await aiSection.locator('[data-provider="codex"][data-state="connected"]').waitFor();
    await run.shot("providers-in-settings");
    noProblems(run);
  });

  await step("slow CLI times out cleanly without hanging", async () => {
    await run.close();
    const { env } = makeFakeClis(run.root, { slowGemini: true });
    await run.start({ env, welcome: true });
    await page().locator(".gr, .sh").first().waitFor();
    const aiSection = await ui.settings("AI and agents");
    const gemini = aiSection.locator('[data-provider="gemini"]');
    await until(
      async () => (await gemini.getAttribute("data-state")) === "unavailable",
      "slow Gemini CLI to time out cleanly",
      25_000,
    );
    await gemini.getByText(/did not respond in time/i).waitFor();
    await run.shot("providers-slow-timeout");
    noProblems(run);
  });
});
