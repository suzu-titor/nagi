// Nothing of Build goes on after Nagi: not its service, and no agent, also one that is at work. It
// needs the service (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { build, listener, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

part("t3-ends", async ({ run, step }) => {
  const b = build(run);
  await step("the service and an agent at work end with Nagi", async () => {
    await b.start();
    await run.app.openSample();
    const { id: workspaceId } = (await run.app.invoke("workspace_list")).find((one) => one.path);
    const id = await run.app.invoke("t3_start", {
      ...{ workspaceId, title: null, message: "hold", attachments: [], model: null },
      ...{ permissions: "full", place: "project" },
    });
    await until(() => b.agent("prompt").length > 0, "the agent to be at it", 90_000);
    await b.thread(id, (one) => one.state === "working");
    const service = listener(b.port());
    const agents = b.agent("started").map((one) => one.pid);
    assert.ok(alive(service));
    assert.ok(agents.some(alive));
    // Closing also waits for the web view, which takes its time.
    const closed = run.app.close();
    // An agent is at work, so Nagi asks first.
    await run.app.ui.getByRole("button", { name: "Quit anyway" }).click({ timeout: 10_000 });
    await until(
      () => !alive(service) && !agents.some(alive),
      "the service and its agents to end",
      20_000,
    );
    await closed;
  });
});
