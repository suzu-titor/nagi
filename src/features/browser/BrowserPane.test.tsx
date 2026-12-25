// @vitest-environment jsdom
import { render, waitFor } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { expect, it, vi } from "vitest";
import { setOverlays } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { panelMotion } from "../../ui/motion";
import { BrowserPane } from "./BrowserPane";

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (cmd: string) =>
    cmd === "browser_snapshot" ? "data:image/png;base64,AA==" : null,
  ),
}));
// jsdom has no layout, so size changes are not simulated here.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
it("hides the native child for overlays and on unmount", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(7, 12, 440, 332));
  const mounted = render(() => <BrowserPane tabId="page" />);
  try {
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("browser_show", {
        id: "page",
        bounds: { x: 7, y: 12, width: 440, height: 332, scale: 1 },
      }),
    );
    setOverlays(1);
    await waitFor(() => expect(mounted.container.querySelector("img")?.src).toMatch(/^data:image/));
    expect(call).toHaveBeenLastCalledWith("browser_hide", { id: "page" });
    setOverlays(0);
    await waitFor(() => expect(mounted.container.querySelector("img")).toBeNull());
    expect(vi.mocked(call).mock.calls.at(-1)?.[0]).toBe("browser_show");
  } finally {
    mounted.unmount();
    rect.mockRestore();
    setOverlays(0);
  }
  await waitFor(() => expect(call).toHaveBeenLastCalledWith("browser_hide", { id: "page" }));
});

it("keeps a page where it is until a closing panel has gone, then moves it once", async () => {
  const box = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 40, 600, 400));
  // A panel that finishes leaving only when told to.
  let gone = () => {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.animate = () => {
    const finished = new Promise<void>((resolve) => {
      gone = resolve;
    });
    return { finished, effect: { getTiming: () => ({ duration: 5000 }) } } as never;
  };
  document.documentElement.style.setProperty("--t-side-out", "190ms");
  window.matchMedia = (() => ({ matches: false })) as never;
  const [open, setOpen] = createSignal(true);
  const moves = () => vi.mocked(call).mock.calls.filter(([c]) => c === "browser_set_bounds");
  function Frame() {
    let panel: HTMLDivElement | undefined;
    panelMotion({ open, active: () => true, el: () => panel, edge: "right" });
    return (
      <>
        <BrowserPane tabId="beside" />
        <Show when={open()}>
          <div ref={panel}>Notes</div>
        </Show>
      </>
    );
  }
  vi.mocked(call).mockClear();
  const mounted = render(Frame);
  try {
    await waitFor(() => expect(call).toHaveBeenCalledWith("browser_show", expect.anything()));
    box.mockReturnValue(new DOMRect(0, 40, 960, 400));
    setOpen(false);
    window.dispatchEvent(new Event("resize"));
    await new Promise((r) => setTimeout(r, 80));
    expect(moves()).toHaveLength(0);
    gone();
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(moves()[0]?.[1]).toEqual({
      id: "beside",
      bounds: { x: 0, y: 40, width: 960, height: 400, scale: 1 },
    });
  } finally {
    mounted.unmount();
    box.mockRestore();
    delete (Element.prototype as Partial<Element>).animate;
  }
});
