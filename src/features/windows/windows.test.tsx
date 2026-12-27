// @vitest-environment jsdom
/** Taking a tab or a mode out of the window with the pointer, up to what the core is told. */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { core, fillWindow, harbour, layOut } from "../shell/fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("../shell/fake-core")).fakeIpc(original as never),
);
const drawn = { width: 1, height: 1, pixels: "AAAAAA==", grip: [0, 0], card: [0, 0, 1, 1] };
// There is no canvas here.
vi.mock("./picture", async (original) => ({
  ...(await original<object>()),
  tabPicture: () => ({ ...drawn, radius: 0 }),
  modePicture: () => ({ ...drawn, radius: 0 }),
  hexOf: () => "#ffffff",
}));

const { default: App } = await import("../../App");
const { openWorkspace, session, tabs } = await import("../../lib/app-state");
const { setExtraWindows } = await import("../../lib/windows");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

async function open() {
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await screen.findByRole("button", { name: "More" });
}
const pointer = (clientX: number, clientY: number) => ({
  clientX,
  clientY,
  button: 0,
  pointerId: 1,
});
const row = () => {
  const found = document.querySelector<HTMLElement>("[data-tab]");
  if (!found) throw new Error("no tab");
  return found;
};
const mode = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  core.reset();
  layOut(() => 0);
  HTMLElement.prototype.setPointerCapture = () => {};
});
afterEach(() => {
  setExtraWindows([]);
  cleanup();
});

describe("a tab", () => {
  it("comes off when it is pulled straight out, even once the pointer has left its row", async () => {
    await open();
    const id = tabs[0]?.id;
    fireEvent.pointerDown(row(), pointer(5, 5));
    // Over the page: the row itself hears nothing of this.
    fireEvent.pointerMove(document.body, pointer(4000, 5));
    fireEvent.pointerMove(document.body, pointer(4100, 9));
    await waitFor(() => expect(core.named("carry_begin")).toHaveLength(1));
    expect(core.named("carry_begin")[0]).toMatchObject({ what: { kind: "tab", id } });
    fireEvent.pointerUp(document.body, pointer(4100, 9));
    await waitFor(() => expect(core.named("carry_drop")).toHaveLength(1));
    const [dropped] = core.named("carry_drop") as unknown as {
      begin: { session: { activeTabId: string } };
    }[];
    expect(dropped?.begin.session.activeTabId).toBe(id);
  });

  it("stays when Escape is pressed", async () => {
    await open();
    fireEvent.pointerDown(row(), pointer(5, 5));
    fireEvent.pointerMove(document.body, pointer(4000, 5));
    fireEvent.pointerMove(document.body, pointer(4100, 9));
    await waitFor(() => expect(core.named("carry_begin")).toHaveLength(1));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.pointerUp(document.body, pointer(4100, 9));
    await waitFor(() => expect(core.named("carry_cancel")).toHaveLength(1));
    expect(core.named("carry_drop")).toHaveLength(0);
  });
});

describe("a mode", () => {
  it("is only chosen by a short press", async () => {
    await open();
    const build = mode("Build");
    fireEvent.pointerDown(build, pointer(5, 5));
    fireEvent.pointerUp(build, pointer(5, 5));
    fireEvent.click(build);
    await waitFor(() => expect(session.layout).toBe("build"));
    expect(core.named("carry_begin")).toHaveLength(0);
  });

  it("comes off when it is held, and is not chosen by letting go", async () => {
    await open();
    const build = mode("Build");
    fireEvent.pointerDown(build, pointer(5, 5));
    await waitFor(() => expect(core.named("carry_begin")).toHaveLength(1));
    expect(core.named("carry_begin")[0]).toMatchObject({ what: { kind: "mode", mode: "build" } });
    fireEvent.pointerMove(document.body, pointer(4000, 400));
    fireEvent.pointerUp(document.body, pointer(4000, 400));
    fireEvent.click(build);
    await waitFor(() => expect(core.named("carry_drop")).toHaveLength(1));
    expect(session.layout).toBe("browse");
  });

  it("that is away comes to the front, and the last one here cannot leave", async () => {
    await open();
    setExtraWindows([
      { label: "win-1", mode: "build" },
      { label: "win-2", mode: "research" },
    ]);
    fireEvent.click(mode("Build"));
    expect(session.layout).toBe("browse");
    expect(core.named("window_hand")).toEqual([{ mode: "build", task: null }]);
    fireEvent.pointerDown(mode("Browse"), pointer(5, 5));
    await new Promise((done) => setTimeout(done, 450));
    expect(core.named("carry_begin")).toHaveLength(0);
  });
});
