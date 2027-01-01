// @vitest-environment jsdom
/** What a person does in Appearance: choosing, making, sharing and undoing themes. */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings, settings } from "../../lib/app-state";
import type { Settings } from "../../lib/contracts";
import { SETTINGS } from "../../lib/settings";
import { type Theme, writeTheme } from "../../lib/theme";
import { ToastHost } from "../../ui";
import { setDraftLook, setDraftTheme, useAppearance } from "./appearance";
import { LookSettings } from "./LookSettings";
import { freeId, freeName } from "./library";
import { PRESETS } from "./presets";
import { ThemeSettings } from "./ThemeSettings";

const mine: Theme = {
  ...(PRESETS.find((t) => t.id === "sakura") as Theme),
  id: "mine",
  name: "Mine",
  author: "",
};

let saved: Settings[] = [];
let file: string | null = null;
let exported: { name: string; text: string }[] = [];
let looks: { dark: boolean; bar: number }[] = [];

function start(changes: Partial<Settings> = {}) {
  setSettings({ ...structuredClone(SETTINGS), ...changes });
  render(() => {
    useAppearance();
    return (
      <>
        <ThemeSettings />
        <LookSettings />
        <ToastHost />
      </>
    );
  });
}

beforeEach(() => {
  saved = [];
  exported = [];
  looks = [];
  file = null;
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  mockIPC(
    (command, args) => {
      const a = args as { settings: Settings };
      if (command === "settings_save") saved.push(a.settings);
      if (command === "theme_import") return file;
      if (command === "theme_export") {
        exported.push(a as never);
        return true;
      }
      if (command === "app_appearance") looks.push(a as never);
      return null;
    },
    { shouldMockEvents: true },
  );
});
afterEach(() => {
  cleanup();
  clearMocks();
  setDraftTheme(null);
  setDraftLook({});
  setSettings(null);
  document.head.querySelector("#nagi-look")?.remove();
  vi.useRealTimers();
});

const styles = () => document.head.querySelector("#nagi-look")?.textContent ?? "";
const radios = (name: string) => within(screen.getByRole("radiogroup", { name }));
const worn = () => document.documentElement.dataset.theme;

describe("choosing a theme", () => {
  it("wears it at once, saves it and colours the window frame", async () => {
    start();
    fireEvent.click(radios("When Windows is light").getByRole("radio", { name: "Sakura" }));
    await waitFor(() => expect(saved.at(-1)?.look.lightTheme).toBe("sakura"));
    expect(styles()).toContain("--chrome:#ecdee1;");
    expect(settings()?.theme).toBe("system");
    await waitFor(() => expect(looks.length).toBeGreaterThan(1));
  });

  it("switches to dark when Light was fixed and a dark theme is chosen", async () => {
    start({ theme: "light" });
    fireEvent.click(radios("Dark themes").getByRole("radio", { name: "Espresso" }));
    await waitFor(() => expect(worn()).toBe("dark"));
    expect(settings()?.theme).toBe("dark");
    expect(styles()).toContain("--surface:#201915;");
  });

  it("puts a theme's gradient behind the new tab page, and only if it has one", async () => {
    start();
    fireEvent.click(radios("When Windows is light").getByRole("radio", { name: "Sakura" }));
    await waitFor(() => expect(document.documentElement.hasAttribute("data-backdrop")).toBe(true));
    expect(styles()).toContain("--backdrop:linear-gradient(#bca8cc, #eabcc6, #f8ded5);");
    fireEvent.click(radios("When Windows is light").getByRole("radio", { name: "Paper" }));
    await waitFor(() => expect(document.documentElement.hasAttribute("data-backdrop")).toBe(false));
  });

  it("moves with the arrow keys", async () => {
    start();
    const first = radios("When Windows is light").getByRole("radio", { name: "Nagi Light" });
    expect(first.tabIndex).toBe(0);
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    await waitFor(() => expect(settings()?.look.lightTheme).toBe("sakura"));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Sakura");
  });
});

describe("a theme of your own", () => {
  const make = () => fireEvent.click(screen.getByRole("button", { name: /Make your own from/ }));

  it("shows changes on the window while editing, and cancel takes them back", async () => {
    start();
    make();
    const hex = screen.getByRole("textbox", { name: "Window and toolbar" });
    fireEvent.input(hex, { target: { value: "#d0d8d0" } });
    await waitFor(() => expect(styles()).toContain("--chrome:#d0d8d0;"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(styles()).toContain("--chrome:#e4e4e2;"));
    expect(saved).toEqual([]);
  });

  it("saves under its name and wears it", async () => {
    start();
    make();
    fireEvent.input(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Harbour fog" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save theme" }));
    await waitFor(() => expect(settings()?.customThemes[0]?.name).toBe("Harbour fog"));
    await waitFor(() => expect(settings()?.look.lightTheme).toBe(settings()?.customThemes[0]?.id));
    expect(screen.getByRole("button", { name: "Edit Harbour fog" })).toBeDefined();
  });

  it("says what it will change when words would be unreadable, and keeps them readable", async () => {
    start();
    make();
    fireEvent.input(screen.getByRole("textbox", { name: "Text" }), {
      target: { value: "#ffffff" },
    });
    expect(await screen.findByText("Changed the text colour so it can be read.")).toBeDefined();
    expect(styles()).not.toContain("--ink:#ffffff;");
    fireEvent.click(screen.getByRole("button", { name: "Save theme" }));
    await waitFor(() => expect(settings()?.customThemes).toHaveLength(1));
    expect(settings()?.customThemes[0]?.colors.ink).not.toBe("#ffffff");
  });

  it("marks a half-typed colour and leaves the window alone", () => {
    start();
    make();
    const hex = screen.getByRole("textbox", { name: "Text" });
    fireEvent.input(hex, { target: { value: "#12" } });
    expect(hex.getAttribute("aria-invalid")).toBe("true");
    expect(styles()).toContain("--ink:#181818;");
  });

  it("closes on Escape, and keeps that Escape from closing Settings", () => {
    start();
    make();
    const name = screen.getByRole("textbox", { name: "Name" });
    const went = fireEvent.keyDown(name, { key: "Escape" });
    // False means the key was used up here.
    expect(went).toBe(false);
    expect(screen.queryByRole("button", { name: "Save theme" })).toBeNull();
  });

  it("comes back after deleting, with Undo", async () => {
    start({ customThemes: [mine], look: { ...SETTINGS.look, lightTheme: "mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete Mine" }));
    await waitFor(() => expect(settings()?.customThemes).toEqual([]));
    await waitFor(() => expect(settings()?.look.lightTheme).toBe("nagi-light"));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(settings()?.customThemes).toEqual([mine]));
    await waitFor(() => expect(settings()?.look.lightTheme).toBe("mine"));
  });

  it("is duplicated with a name of its own", async () => {
    start({ customThemes: [mine] });
    fireEvent.click(screen.getByRole("button", { name: "Duplicate Mine" }));
    await waitFor(() => expect(settings()?.customThemes).toHaveLength(2));
    expect(settings()?.customThemes[1]).toMatchObject({ name: "Mine copy", id: "mine-copy" });
  });

  it("is exported as a theme file that reads back", async () => {
    start({ customThemes: [mine] });
    fireEvent.click(screen.getByRole("button", { name: "Export Mine" }));
    await waitFor(() => expect(exported).toHaveLength(1));
    expect(exported[0]).toEqual({ name: "Mine", text: writeTheme(mine) });
  });
});

describe("importing", () => {
  const press = () => fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));

  it("adds the file under a free name and wears it", async () => {
    file = writeTheme({ ...mine, id: "nagi-light", name: "Nagi Light" });
    start();
    press();
    expect(await screen.findByText(/^Imported Nagi Light 2\./)).toBeDefined();
    expect(settings()?.customThemes[0]).toMatchObject({ id: "nagi-light-2", name: "Nagi Light 2" });
    expect(settings()?.look.lightTheme).toBe("nagi-light-2");
  });

  it("says why a file is refused, and changes nothing", async () => {
    file = writeTheme(mine).replace('"#ecdee1"', '"url(https://example.com/x)"');
    start();
    press();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't import that theme.*must be a colour/);
    expect(saved).toEqual([]);
    expect(styles()).not.toContain("url(");
  });

  it("does nothing when the person cancels", async () => {
    start();
    press();
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saved).toEqual([]);
  });
});

describe("the look", () => {
  it("is saved and applied: font, density, motion, accent", async () => {
    start();
    const pick = (label: string, value: string) => {
      const select = screen.getByRole("combobox", { name: label }) as HTMLSelectElement;
      select.selectedIndex = [...select.options].findIndex((o) => o.textContent === value);
      fireEvent.change(select);
    };
    pick("Interface font", "Segoe UI");
    pick("Density", "Compact");
    pick("Motion", "Less");
    fireEvent.click(radios("Accent colour").getByRole("radio", { name: "Moss" }));
    await waitFor(() =>
      expect(saved.at(-1)?.look).toMatchObject({
        uiFont: "segoe",
        density: "compact",
        motion: "less",
        accent: "#4d6b2a",
      }),
    );
    const root = document.documentElement;
    expect(root.dataset.density).toBe("compact");
    expect(root.dataset.motion).toBe("less");
    expect(styles()).toContain("--row-step:-4px");
    expect(styles()).toContain("--t-tab:0ms");
    expect(styles()).toContain("--accent:#4d6b2a");
  });

  it("previews a slider as it moves and saves where it stops", async () => {
    start();
    const corners = screen.getByRole("slider", { name: "Corners" }) as HTMLInputElement;
    fireEvent.input(corners, { target: { value: "0" } });
    await waitFor(() => expect(styles()).toContain("--radius-dialog:0px"));
    expect(saved).toEqual([]);
    fireEvent.change(corners, { target: { value: "0" } });
    await waitFor(() => expect(saved.at(-1)?.look.corners).toBe(0));
    expect(corners.getAttribute("aria-valuetext")).toBe("Square");
  });

  it("goes back to the usual look, keeping the themes", async () => {
    start({ look: { ...SETTINGS.look, corners: 0, textSize: 1.2, lightTheme: "sakura" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset look" }));
    await waitFor(() =>
      expect(saved.at(-1)?.look).toEqual({ ...SETTINGS.look, lightTheme: "sakura" }),
    );
  });

  it("makes menus solid with Reduce transparency and says so under Glass", async () => {
    start();
    fireEvent.click(screen.getByRole("switch", { name: "Reduce transparency" }));
    await waitFor(() => expect(document.documentElement.hasAttribute("data-solid")).toBe(true));
    expect(styles()).toContain("--float-blur:none");
    expect(screen.queryByRole("slider", { name: "Glass" })).toBeNull();
    expect(screen.getByText("Off while Reduce transparency is on.")).toBeDefined();
  });
});

describe("free names", () => {
  it("never repeats a name or takes a built-in id", () => {
    expect(freeName("Sakura", PRESETS)).toBe("Sakura 2");
    expect(freeName("x".repeat(60), [])).toHaveLength(40);
    expect(freeId("Nagi Dark", [])).toBe("nagi-dark-2");
    expect(freeId("抹茶", [])).toBe("theme");
  });
});
