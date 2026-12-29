// Nothing that Nagi started outlives it: not its web views, not an assistant in the middle of an
// answer, whether Nagi is closed, its interface has crashed or it is killed. SIMULATED assistant.
import assert from "node:assert/strict";
import { powershell, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";
import { part } from "./part.mjs";
import { alive } from "./suite.mjs";

/** Every process below one, as id and name. Windows uses ids again, so both have to match. */
async function below(pid) {
  const list = JSON.parse(
    await powershell([
      "-Command",
      "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name | ForEach-Object { ,@($_.ProcessId, $_.ParentProcessId, $_.Name) })",
    ]),
  );
  const found = [];
  let parents = [pid];
  while (parents.length) {
    const children = list.filter(([id, parent]) => parents.includes(parent) && id !== parent);
    found.push(...children.map(([id, , name]) => ({ id, name })));
    parents = children.map(([id]) => id);
  }
  return found;
}

part("ending", async ({ run, docs, ui, step }) => {
  const begin = async (open) => {
    await run.start();
    if (open) await ui.openSample();
    else await ui.openProject("Harbour tides");
    await ui.go(docs.guide);
    await ui.showConversation();
  };
  /** An answer that never comes to its end, and all that runs for it. */
  const busy = async () => {
    const before = run.agent("run").length;
    await ui.newConversation();
    await ui.say("[simulate: slow] Tell me about the harbour.");
    await until(() => run.agent("run").length > before, "the assistant", 30_000);
    const pid = run.agent("run").at(-1).pid;
    assert.ok(alive(pid));
    const all = await below(run.app.pid);
    assert.ok(all.some(({ id }) => id === pid));
    assert.ok(all.some(({ name }) => name === (CHROMIUM ? "nagi.exe" : "msedgewebview2.exe")));
    return all;
  };
  const gone = async (all) => {
    let left = all;
    await until(
      () => {
        left = left.filter(({ id }) => alive(id));
        if (left.length) throw new Error(left.map(({ name }) => name).join(", "));
        return true;
      },
      "everything it started to end",
      20_000,
    );
  };

  await step("nothing goes on after closing in the middle of an answer", async () => {
    await begin(true);
    const all = await busy();
    assert.equal(await run.close(), 0);
    await gone(all);
  });

  await step("a crash of the interface starts nothing twice, and leaves nothing", async () => {
    await begin(false);
    const all = await busy();
    const agents = run.agent("run").length;
    await run.app.crashInterface();
    assert.equal(run.agent("run").length, agents);
    const after = await below(run.app.pid);
    assert.ok(after.length <= all.length + 2, `${all.length} processes, then ${after.length}`);
    await run.kill();
    await gone([...all, ...after]);
  });

  await step("nothing goes on after Nagi was killed", async () => {
    await begin(false);
    const all = await busy();
    await run.kill();
    await gone(all);
  });
});
