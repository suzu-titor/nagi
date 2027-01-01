// @vitest-environment jsdom
import { render, waitFor } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { expect, it, vi } from "vitest";
import { setOverlays, setRuntime } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { panelMotion } from "../../ui/motion";
import { BrowserPane, type Surface } from "./BrowserPane";
import { isUp, lastLook, markUp, remember } from "./places";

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
        under: true,
      }),
    );
    // It comes up once it has drawn itself, so nobody sees it empty.
    await waitFor(() =>
      expect(vi.mocked(call).mock.calls.slice(-2)).toEqual([
        ["frame_painted", { id: "page" }],
        ["frame_under", { id: "page", under: false }],
      ]),
    );
    setOverlays(1);
    await waitFor(() => expect(mounted.container.querySelector("img")?.src).toMatch(/^data:image/));
    // Under the interface, where it goes on. Only a page nobody looks at for long is hidden.
    await waitFor(() =>
      expect(call).toHaveBeenLastCalledWith("frame_under", { id: "page", under: true }),
    );
    expect(call).not.toHaveBeenCalledWith("browser_hide", { id: "page" });
    await waitFor(() => expect(document.documentElement.hasAttribute("data-stepping")).toBe(false));
    setOverlays(0);
    await waitFor(() => expect(mounted.container.querySelector("img")).toBeNull());
    expect(vi.mocked(call).mock.calls.slice(-2)).toEqual([
      ["browser_show", expect.anything()],
      ["frame_under", { id: "page", under: false }],
    ]);
  } finally {
    mounted.unmount();
    rect.mockRestore();
    setOverlays(0);
  }
  await waitFor(() => expect(call).toHaveBeenLastCalledWith("browser_hide", { id: "page" }));
});

const page = (id: string, drawn: boolean) =>
  ({ id, url: "https://example.org/", loading: !drawn, drawn, error: null }) as never;

it("keeps the page before until the next one has drawn", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  // The second page is new and has nothing to show for a while.
  vi.mocked(call).mockImplementation((async (cmd: string, args: { id: string }) => {
    if (cmd === "browser_show") return args.id !== "next";
    return cmd === "browser_snapshot" || cmd === "browser_keepsake"
      ? "data:image/png;base64,AA=="
      : null;
  }) as never);
  setRuntime("first", page("first", true));
  setRuntime("next", page("next", false));
  const [id, setId] = createSignal("first");
  vi.mocked(call).mockClear();
  const said = () =>
    vi.mocked(call).mock.calls.map(([c, a]) => {
      const { id, under } = a as { id: string; under?: boolean };
      return `${c} ${id}${c === "frame_under" ? (under ? " down" : " up") : ""}`;
    });
  const mounted = render(() => <BrowserPane tabId={id()} />);
  try {
    await waitFor(() => expect(said()).toContain("frame_under first up"));
    vi.mocked(call).mockClear();
    setId("next");
    await waitFor(() => expect(said()).toContain("browser_show next"));
    await new Promise((r) => setTimeout(r, 60));
    expect(said()).toEqual(["frame_corners next", "browser_show next"]);
    setRuntime("next", page("next", true));
    await waitFor(() => expect(said()).toContain("browser_hide first"));
    expect(said()).toEqual([
      ...["frame_corners next", "browser_show next"],
      ...["browser_show next", "frame_painted next", "frame_under next up"],
      ...["frame_under first down", "browser_keepsake first", "browser_hide first"],
    ]);
  } finally {
    mounted.unmount();
    rect.mockRestore();
  }
});

it("comes back at once, even while the picture of it is still being taken", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  const png = "data:image/png;base64,AA==";
  const answers = (keepsake: unknown) => async (cmd: string) =>
    cmd === "browser_keepsake" ? keepsake : cmd === "browser_snapshot" ? png : null;
  vi.mocked(call).mockImplementation(answers(new Promise(() => {})) as never);
  setRuntime("one", page("one", true));
  setRuntime("two", page("two", true));
  const [id, setId] = createSignal("one");
  const shows = (of: string) =>
    vi
      .mocked(call)
      .mock.calls.filter(([c, a]) => c === "browser_show" && (a as { id: string }).id === of)
      .length;
  const mounted = render(() => <BrowserPane tabId={id()} />);
  try {
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("frame_under", { id: "one", under: false }),
    );
    const before = shows("one");
    setId("two");
    await waitFor(() => expect(call).toHaveBeenCalledWith("browser_keepsake", { id: "one" }));
    setId("one");
    await waitFor(() => expect(shows("one")).toBeGreaterThan(before));
    expect(call).not.toHaveBeenCalledWith("browser_hide", { id: "one" });
  } finally {
    mounted.unmount();
    vi.mocked(call).mockImplementation(answers(null) as never);
    rect.mockRestore();
  }
});

it("lowers an inherited native surface even when its snapshot stalls", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  markUp("inherited", true);
  setOverlays(1);
  vi.mocked(call).mockImplementationOnce(() => new Promise(() => {}));
  const mounted = render(() => <BrowserPane tabId="inherited" />);
  try {
    expect(document.documentElement.hasAttribute("data-stepping")).toBe(true);
    await waitFor(() => expect(isUp("inherited")).toBe(false));
    expect(call).toHaveBeenCalledWith("frame_under", { id: "inherited", under: true });
  } finally {
    mounted.unmount();
    rect.mockRestore();
    setOverlays(0);
  }
});

it("lets what floats wait until the page's picture has been painted", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  const stepping = () => document.documentElement.hasAttribute("data-stepping");
  vi.mocked(call).mockClear();
  const mounted = render(() => <BrowserPane tabId="waits" />);
  try {
    await waitFor(() => expect(call).toHaveBeenCalledWith("browser_show", expect.anything()));
    await new Promise((r) => setTimeout(r, 30));
    setOverlays(1);
    expect(stepping()).toBe(true);
    await waitFor(() => expect(mounted.container.querySelector("img")).not.toBeNull());
    expect(stepping()).toBe(true);
    expect(call).not.toHaveBeenCalledWith("frame_under", { id: "waits", under: true });
    await waitFor(() => expect(stepping()).toBe(false));
    expect(call).toHaveBeenLastCalledWith("frame_under", { id: "waits", under: true });
  } finally {
    mounted.unmount();
    rect.mockRestore();
    setOverlays(0);
  }
});

it("stays until what lies under it has been drawn", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  const frames: FrameRequestCallback[] = [];
  vi.mocked(call).mockClear();
  const mounted = render(() => <BrowserPane tabId="last" />);
  const said = () => vi.mocked(call).mock.calls;
  try {
    await waitFor(() => expect(isUp("last")).toBe(true));
    vi.mocked(call).mockClear();
    const held = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((f) => {
      frames.push(f);
      return 1;
    });
    mounted.unmount();
    await new Promise((r) => setTimeout(r, 40));
    expect(said()).not.toContainEqual(["frame_under", { id: "last", under: true }]);
    frames.shift()?.(0);
    frames.shift()?.(0);
    await waitFor(() =>
      expect(said()).toContainEqual(["frame_under", { id: "last", under: true }]),
    );
    held.mockRestore();
  } finally {
    rect.mockRestore();
  }
});

it("hides a page that has been covered for a while, and draws it before it is back", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  vi.mocked(call).mockClear();
  const mounted = render(() => <BrowserPane tabId="rests" />);
  // The page of the test before may still be on its way out.
  const said = () =>
    vi
      .mocked(call)
      .mock.calls.filter(([, args]) => (args as { id?: string })?.id === "rests")
      .map(([c]) => c);
  try {
    await waitFor(() => expect(said()).toContain("frame_under"));
    setOverlays(1);
    await waitFor(() => expect(said()).toContain("browser_hide"), { timeout: 6000 });
    vi.mocked(call).mockClear();
    setOverlays(0);
    await waitFor(() => expect(said().at(-1)).toBe("frame_under"));
    expect(said()).toEqual(["browser_show", "frame_painted", "frame_under"]);
  } finally {
    mounted.unmount();
    rect.mockRestore();
    setOverlays(0);
  }
}, 10_000);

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

it("fades a mode in from its last picture, and lets it go on for whoever comes back", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  const fades: (() => void)[] = [];
  document.documentElement.style.setProperty("--t-tab", "200ms");
  HTMLElement.prototype.animate = () =>
    ({
      finished: new Promise<void>((done) => fades.push(done)),
      effect: { getTiming: () => ({ duration: 200 }) },
    }) as unknown as Animation;
  const said: string[] = [];
  let scene = "harbour";
  const build: Surface = {
    show: async () => void said.push("show"),
    move: async () => {},
    hide: async () => void said.push("hide"),
    snapshot: async () => void said.push("large picture") as never,
    keepsake: async () => {
      said.push("picture");
      return "data:image/jpeg;base64,AA==";
    },
    reload: async () => {},
    page: () => ({ url: "", ready: true, drawn: true }),
    ...{ scene: () => scene, fades: true, lingers: 60_000 },
  };
  const [open, setOpen] = createSignal(true);
  vi.mocked(call).mockClear();
  const mounted = render(() => (
    <Show when={open()}>
      <BrowserPane tabId="build" surface={build}>
        <p>frame</p>
      </BrowserPane>
    </Show>
  ));
  const picture = () => mounted.container.querySelector("img");
  try {
    await waitFor(() => expect(isUp("build")).toBe(true));
    // The first time there is no picture to fade in, only the frame.
    expect(fades).toHaveLength(0);
    setOpen(false);
    await waitFor(() => expect(said).toEqual(["show", "picture"]));
    setOpen(true);
    expect(picture()?.src).toMatch(/jpeg/);
    expect(mounted.container.textContent).toBe("frame");
    await waitFor(() => expect(said.slice(2)).toEqual(["show"]));
    await new Promise((r) => setTimeout(r, 30));
    expect(isUp("build")).toBe(false);
    fades[0]?.();
    await waitFor(() => expect(isUp("build")).toBe(true));

    // In another project the picture would be of the wrong one.
    setOpen(false);
    await waitFor(() => expect(said).toHaveLength(4));
    scene = "lights";
    setOpen(true);
    expect(picture()).toBeNull();
    await waitFor(() => expect(isUp("build")).toBe(true));
    expect(said).not.toContain("hide");
    expect(said).not.toContain("large picture");
  } finally {
    mounted.unmount();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    rect.mockRestore();
  }
});

it("hands the keyboard on to a page that is slower to come than the one before is to go", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 300));
  let drawn = () => {};
  vi.mocked(call).mockImplementation((async (
    cmd: string,
    args: { id: string; under?: boolean },
  ) => {
    if (cmd === "frame_painted" && args.id === "slow")
      return new Promise<void>((done) => {
        drawn = done;
      });
    return cmd === "frame_under" && args.under ? true : null;
  }) as never);
  setRuntime("quick", page("quick", true));
  setRuntime("slow", page("slow", true));
  const [id, setId] = createSignal("quick");
  const mounted = render(() => <BrowserPane tabId={id()} />);
  try {
    await waitFor(() => expect(isUp("quick")).toBe(true));
    setId("slow");
    await waitFor(() => expect(isUp("quick")).toBe(false), { timeout: 3000 });
    expect(call).not.toHaveBeenCalledWith("browser_focus", { id: "slow" });
    drawn();
    await waitFor(() => expect(call).toHaveBeenCalledWith("browser_focus", { id: "slow" }));
  } finally {
    mounted.unmount();
    rect.mockRestore();
  }
});

it("keeps no picture of an address the page has left", () => {
  remember("moves", "400x300", "data:image/png;base64,AA==", "https://example.org/a");
  expect(lastLook("moves", "400x300", "https://example.org/a")).toMatch(/^data:/);
  expect(lastLook("moves", "400x300", "https://example.org/b")).toBeNull();
});
