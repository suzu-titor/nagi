// @vitest-environment jsdom
/** Searching from the address field: keywords, and what is offered while typing. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings } from "../../lib/app-state";
import type { Settings } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { SETTINGS } from "../../lib/settings";
import { AddressField } from "./AddressField";

vi.mock("../../lib/ipc", () => ({ call: vi.fn(), on: vi.fn(async () => () => {}) }));

const sent: string[] = [];
const aside: string[] = [];

function start(changes: Partial<Settings> = {}) {
  setSettings({ ...structuredClone(SETTINGS), ...changes });
  render(() => (
    <AddressField
      tab={undefined}
      runtime={undefined}
      bookmarked={false}
      coming={false}
      onSubmit={(text, apart) => (apart ? aside : sent).push(text)}
      onSelectTab={() => {}}
      onToggleBookmark={() => {}}
    />
  ));
  const field = screen.getByRole("combobox") as HTMLInputElement;
  field.focus();
  return field;
}
const type = (field: HTMLInputElement, value: string) =>
  fireEvent.input(field, { target: { value } });

beforeEach(() => {
  sent.length = 0;
  aside.length = 0;
  vi.mocked(call).mockImplementation((async (command: string) =>
    command === "history_suggest"
      ? [{ id: "h", url: "https://ocean.example.org/tides", title: "Tide tables" }]
      : []) as typeof call);
});
afterEach(() => {
  cleanup();
  setSettings(null);
});

describe("a keyword", () => {
  it("names its engine in the field and searches there", () => {
    const field = start();
    type(field, "g ");
    expect(screen.getByText("Google")).toBeTruthy();
    expect(field.value).toBe("");
    expect(field.getAttribute("aria-label")).toBe("Search Google");
    type(field, "tide tables");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(sent).toEqual(["https://www.google.com/search?q=tide%20tables"]);
  });

  it("goes back to plain words with Backspace, which the usual engine then searches", () => {
    const field = start();
    type(field, "g ");
    type(field, "tides");
    field.setSelectionRange(0, 0);
    fireEvent.keyDown(field, { key: "Backspace" });
    expect(screen.queryByText("Google")).toBeNull();
    expect(field.value).toBe("g tides");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(sent).toEqual(["https://duckduckgo.com/?q=g%20tides"]);
  });

  it("is dropped by Escape", () => {
    const field = start();
    type(field, "g ");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByText("Google")).toBeNull();
  });
});

describe("what is offered while typing", () => {
  it("includes pages visited before", async () => {
    const field = start();
    type(field, "tid");
    expect(await screen.findByRole("option", { name: /Tide tables.*History/ })).toBeTruthy();
  });

  it("leaves history out when suggestions from it are off", () => {
    const field = start({
      search: { ...SETTINGS.search, suggest: { tabs: true, bookmarks: true, history: false } },
    });
    type(field, "tid");
    expect(screen.queryByRole("option")).toBeNull();
    expect(vi.mocked(call).mock.calls.map(([c]) => c)).not.toContain("history_suggest");
  });
});

describe("safety warning state", () => {
  it("shows Unsafe instead of a padlock and hides bookmarking on a warning page", () => {
    setSettings(structuredClone(SETTINGS));
    render(() => (
      <AddressField
        tab={{
          id: "t1",
          workspaceId: "w1",
          url: "https://nav.smartscreen.msft.net/phishingdemo.html",
          title: "Reported Unsafe Site",
          position: 0,
          pinned: false,
          scrollY: 0,
          lastActiveAt: 1,
        }}
        runtime={{
          id: "t1",
          url: "https://nav.smartscreen.msft.net/phishingdemo.html",
          title: "Reported Unsafe Site",
          favicon: null,
          loading: false,
          canGoBack: true,
          canGoForward: false,
          live: true,
          audible: false,
          zoom: 1,
          warning: true,
          error: null,
        }}
        bookmarked={false}
        coming={false}
        onSubmit={() => {}}
        onSelectTab={() => {}}
        onToggleBookmark={() => {}}
      />
    ));
    expect(screen.getByText("Unsafe")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bookmark this page" })).toBeNull();
  });
});

describe("what the field adds by itself", () => {
  const add = async (field: HTMLInputElement, value: string) => {
    type(field, value);
    await vi.waitFor(() => expect(field.value).toBe("ocean.example.org"));
  };

  it("is the rest of a visited site, selected, and Enter goes there", async () => {
    const field = start();
    await add(field, "oce");
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 17]);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(sent).toEqual(["https://ocean.example.org"]);
  });

  it("is not put back after it was deleted", async () => {
    const field = start();
    await add(field, "oce");
    fireEvent.input(field, { target: { value: "oce" }, inputType: "deleteContentBackward" });
    await new Promise((done) => setTimeout(done));
    expect(field.value).toBe("oce");
  });

  it("opens in a tab of its own with Alt and Enter", async () => {
    const field = start();
    await add(field, "oce");
    fireEvent.keyDown(field, { key: "Enter", altKey: true });
    expect([sent, aside]).toEqual([[], ["https://ocean.example.org"]]);
  });

  it("goes at once with what is pasted by Paste and go", () => {
    const field = start();
    field.dataset.go = "";
    type(field, " example.net/a ");
    expect(sent).toEqual(["example.net/a"]);
  });
});
