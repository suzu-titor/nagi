// Where the files could not be copied before a turn, the turn says that it can't be undone. It needs
// the service (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("t3-no-copy", async ({ run, ui, step }) => {
  const b = build(run);

  await step("a turn without a copy says that it can't be undone", async () => {
    // Longer than anybody waits.
    await b.start({ env: { NAGI_HOLD_COPIES: "600000" } });
    await run.app.openSample();
    const { id: workspaceId } = (await run.app.invoke("workspace_list")).find((one) => one.path);
    const id = await run.app.invoke("t3_start", {
      ...{ workspaceId, title: null, message: "write herbs.html", attachments: [], model: null },
      ...{ permissions: "full", place: "project" },
    });
    await b.thread(id, (one) => one.state === "done", 100_000);
    await ui.layout("Build").click();
    await run.app.invoke("t3_go", { threadId: id });
    const page = await b.shown();
    await page.getByText("This turn can't be undone").first().waitFor();
    await run.shot("no copy");
    await page.getByRole("button", { name: "Open page", exact: true }).first().waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).first().click();
    await page.getByText("This turn can't be undone").first().waitFor({ state: "detached" });
  });
});
