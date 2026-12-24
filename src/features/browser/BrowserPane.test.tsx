// @vitest-environment jsdom
import { render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { setOverlays } from "../../lib/app-state";
import { call } from "../../lib/ipc";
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
        bounds: { x: 7, y: 12, width: 440, height: 332 },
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
