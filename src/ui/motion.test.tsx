// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, For, Show } from "solid-js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { overlays } from "../lib/app-state";
import { closeMenu, Dialog, MenuHost, openMenu, Segmented } from ".";
import { appear, panelMotion, rowsMove, settling } from "./motion";

/** Movements that only end when a test says so, which jsdom cannot run itself. */
interface Running {
  el: Element;
  frames: Keyframe[];
  ms: number;
  end: () => void;
}
let running: Running[] = [];
let reduced = false;
const finish = async () => {
  for (const movement of running.splice(0)) movement.end();
  await Promise.resolve();
  await Promise.resolve();
};
const copies = () => document.querySelectorAll("[data-leaving]");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  const tokens = {
    "--t-pop": "190ms",
    "--t-pop-out": "120ms",
    "--t-tab": "210ms",
    "--t-row": "210ms",
    "--t-side": "260ms",
    "--t-side-out": "190ms",
    "--t-fade": "100ms",
  };
  for (const [name, value] of Object.entries(tokens)) {
    document.documentElement.style.setProperty(name, value);
  }
});

beforeEach(() => {
  running = [];
  reduced = false;
  window.matchMedia = ((query: string) => ({
    matches: reduced && query.includes("reduced-motion"),
  })) as typeof matchMedia;
  Element.prototype.getAnimations = () => [];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 200, 100),
  );
  Element.prototype.animate = function (
    this: Element,
    frames: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    const ms = typeof options === "object" ? Number(options.duration) : Number(options);
    let end = () => {};
    const finished = new Promise<Animation>((resolve) => {
      end = () => resolve({} as Animation);
    });
    running.push({ el: this, frames: frames as Keyframe[], ms, end });
    return { finished, cancel: end, effect: { getTiming: () => ({ duration: ms }) } } as never;
  };
});

afterEach(async () => {
  closeMenu();
  cleanup();
  await finish();
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).animate;
});

function dialog() {
  const [open, setOpen] = createSignal(false);
  render(() => (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Ask
      </button>
      <Dialog open={open()} title="Delete this?" onClose={() => setOpen(false)}>
        <input aria-label="Name" />
      </Dialog>
    </>
  ));
  const opener = screen.getByText("Ask");
  opener.focus();
  fireEvent.click(opener);
  return { opener, setOpen };
}

describe("closing", () => {
  it("is done at once, and only a copy that cannot be reached is left to fade", async () => {
    const { opener } = dialog();
    fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Tides" } });
    fireEvent.click(screen.getByLabelText("Close"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(document.activeElement).toBe(opener);
    const copy = document.querySelector<HTMLElement>(".ui-dialog[data-leaving]");
    expect(copy?.inert).toBe(true);
    expect(copy?.querySelector("input")?.value).toBe("Tides");
    // Native pages would draw over the fading copy, so they wait for it.
    expect(overlays()).toBe(1);

    await finish();
    expect(copies()).toHaveLength(0);
    expect(overlays()).toBe(0);
  });

  it("can be undone half way, leaving one of everything", async () => {
    render(() => (
      <>
        <button type="button">Anchor</button>
        <MenuHost />
      </>
    ));
    const anchor = screen.getByText("Anchor");
    anchor.focus();
    const items = [{ label: "One", onSelect: () => {} }];
    openMenu(anchor, "Things", items);
    closeMenu();
    openMenu(anchor, "Things", items);

    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe("One");

    await finish();
    expect(copies()).toHaveLength(0);
    expect(overlays()).toBe(1);
    expect(document.activeElement?.textContent).toBe("One");
  });
});

describe("a side panel", () => {
  function panel() {
    const [open, setOpen] = createSignal(true);
    function Frame() {
      let el: HTMLDivElement | undefined;
      panelMotion({ open, active: () => true, el: () => el, edge: "left" });
      return (
        <div class="sh">
          <main />
          <Show when={open()}>
            <nav ref={el} aria-label="Project">
              <button type="button">A tab</button>
            </nav>
          </Show>
        </div>
      );
    }
    render(Frame);
    return setOpen;
  }

  it("slides out as a copy while the page waits, and comes back cleanly", async () => {
    const setOpen = panel();
    setOpen(false);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "A tab" })).toBeNull();
    expect(settling()).toBe(true);

    // Asked for again before it has gone.
    setOpen(true);
    expect(settling()).toBe(false);
    expect(copies()).toHaveLength(0);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    await finish();
    expect(settling()).toBe(false);
  });

  it("goes under an application beside it, not across it", () => {
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      if (this.matches(".ap-panel")) return new DOMRect(48, 10, 400, 100);
      return new DOMRect(456, 10, 200, 100);
    });
    render(() => <aside class="ap-panel" data-side="left" />);
    const setOpen = panel();
    setOpen(false);
    expect(document.querySelector<HTMLElement>("[data-leaving]")?.style.left).toBe("448px");
  });
});

describe("new words on paper that stays", () => {
  it("fade in, except around a page, which would show through", () => {
    const { container } = render(() => (
      <section>
        <p>Words</p>
        <div>
          <div class="browser-pane" />
        </div>
      </section>
    ));
    const parts = container.querySelectorAll("section > *");
    appear(parts);
    expect(running.map((r) => r.el)).toEqual([parts[0]]);
    expect(Object.keys(running[0]?.frames[0] ?? {})).toEqual(["opacity"]);
  });

  it("are simply there with reduced motion", () => {
    reduced = true;
    render(() => <p>Words</p>);
    appear([screen.getByText("Words")]);
    expect(running).toHaveLength(0);
  });
});

describe("with reduced motion", () => {
  it("fades for a moment and moves nothing", () => {
    reduced = true;
    dialog();
    fireEvent.click(screen.getByLabelText("Close"));
    const fade = running.at(-1);
    expect(fade?.ms).toBe(100);
    for (const frame of fade?.frames ?? []) expect(Object.keys(frame)).toEqual(["opacity"]);
  });

  it("puts the selection on the new choice without carrying it there", () => {
    reduced = true;
    const [value, setValue] = createSignal("covers");
    render(() => (
      <Segmented
        label="Show as"
        value={value()}
        options={[
          { value: "covers", label: "Covers" },
          { value: "list", label: "List" },
        ]}
        onChange={setValue}
      />
    ));
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(document.querySelector(".ui-glide")).toBeNull();
    expect(running).toHaveLength(0);
  });
});

describe("the selection", () => {
  it("travels to the new choice and leaves nothing behind", async () => {
    const [value, setValue] = createSignal("covers");
    render(() => (
      <Segmented
        label="Show notebooks as"
        value={value()}
        options={[
          { value: "covers", label: "Covers" },
          { value: "list", label: "List" },
        ]}
        onChange={setValue}
      />
    ));
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    // Changed its mind before the pill arrived.
    fireEvent.click(screen.getByRole("radio", { name: "Covers" }));
    expect(document.querySelectorAll(".ui-glide")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "Covers" }).getAttribute("aria-checked")).toBe("true");

    await finish();
    expect(document.querySelector(".ui-glide")).toBeNull();
    expect(document.querySelector("[data-glide], [data-glide-to]")).toBeNull();
  });
});

describe("a list whose rows go", () => {
  const sizes = { offsetWidth: 200, offsetHeight: 30, offsetLeft: 0 };
  beforeEach(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    for (const [name, value] of Object.entries(sizes)) {
      vi.spyOn(HTMLElement.prototype, name as "offsetWidth", "get").mockReturnValue(value);
    }
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return [...(this.parentElement?.children ?? [])].indexOf(this) * 30;
    });
  });

  it("fades the one that went where it was, and closes up under it", async () => {
    const [rows, setRows] = createSignal(["a", "b", "c"]);
    render(() => (
      <ul ref={rowsMove}>
        <For each={rows()}>{(row) => <li data-line={row}>{row}</li>}</For>
      </ul>
    ));
    setRows(["a", "c"]);
    await Promise.resolve();
    expect(copies()).toHaveLength(1);
    const copy = copies()[0] as HTMLElement;
    expect([copy.textContent, copy.style.top]).toEqual(["b", "30px"]);
    // It answers to nothing any more.
    expect([copy.inert, copy.getAttribute("data-line")]).toEqual([true, null]);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["a", "c"]);
    const moved = running.find((m) => m.el.textContent === "c");
    expect(moved?.frames[0]).toMatchObject({ translate: "0px 30px" });
    await finish();
    expect(copies()).toHaveLength(0);
  });

  it("keeps still when a row is only drawn anew", async () => {
    const [rows, setRows] = createSignal([{ at: 1 }, { at: 2 }]);
    render(() => (
      <ul ref={rowsMove}>
        <For each={rows()}>{(row) => <li>{row.at}</li>}</For>
      </ul>
    ));
    setRows(([first]) => [first as { at: number }, { at: 3 }]);
    await Promise.resolve();
    expect(running).toEqual([]);
  });
});
