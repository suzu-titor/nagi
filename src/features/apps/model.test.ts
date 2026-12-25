import { describe, expect, it } from "vitest";
import { APP_LIMIT, APP_WIDTH, normalizeApps, type SideApp } from "../../lib/prefs/apps";
import { CATALOGUE } from "./catalogue";
import { MARKS } from "./marks";
import { fromAddress, fromCatalogue, letter, moved, panelFit, saysUnread } from "./model";

const names = (items: { id: string }[] | null) => items?.map((item) => item.id);

describe("adding by address", () => {
  it.each([
    ["example.com", "https://example.com/", "example.com"],
    ["  www.example.com/board ", "https://www.example.com/board", "example.com"],
    [
      "http://intranet.example.org/a?b=1",
      "http://intranet.example.org/a?b=1",
      "intranet.example.org",
    ],
    ["localhost:3000", "http://localhost:3000/", "localhost"],
  ])("takes %s", (typed, url, title) => {
    expect(fromAddress(typed, "a")).toMatchObject({ url, title, known: null });
  });

  it.each([
    "",
    "two words",
    "word",
    "file:///C:/secret.txt",
    "javascript:alert(1)",
    "data:text/html,hi",
    "nagi:newtab",
  ])("refuses %j", (typed) => {
    expect(fromAddress(typed, "a")).toBeNull();
  });
});

describe("the catalogue", () => {
  it("adds a service pinned, with notifications on and nothing running behind", () => {
    const [discord] = CATALOGUE;
    expect(discord && fromCatalogue(discord, "a")).toMatchObject({
      known: "discord",
      pinned: true,
      notify: true,
      background: false,
      muted: false,
      width: APP_WIDTH.start,
    });
  });

  it("has a secure address for everything, and a mark for all but the one without", () => {
    for (const app of CATALOGUE) expect(app.url).toMatch(/^https:\/\//);
    expect(CATALOGUE.filter((app) => !MARKS[app.key]).map((app) => app.key)).toEqual(["grok"]);
  });
});

it("moves an app along the rail and stops at the ends", () => {
  const items = ["a", "b", "c"].map((id) => fromAddress(`${id}.example`, id) as SideApp);
  expect(names(moved(items, "a", 2))).toEqual(["b", "c", "a"]);
  expect(names(moved(items, "c", -5))).toEqual(["c", "a", "b"]);
  expect(moved(items, "a", -1)).toBeNull();
  expect(moved(items, "nobody", 1)).toBeNull();
});

describe("something waiting, read from the title", () => {
  it.each(["(3) Discord", "(99+) Chat", "• Team"])("sees it in %s", (title) => {
    expect(saysUnread(title, null)).toBe(true);
  });

  it("reads Gmail's own form", () => {
    expect(saysUnread("Inbox (2) - someone - Gmail", "gmail")).toBe(true);
    expect(saysUnread("Inbox - someone - Gmail", "gmail")).toBe(false);
  });

  it("leaves a number that is part of a headline alone", () => {
    expect(saysUnread("The ten (10) best tides", null)).toBe(false);
    expect(saysUnread("Discord", "discord")).toBe(false);
  });
});

it("draws a letter for a site without an icon", () => {
  expect(letter("intranet.example.org")).toBe("I");
  expect(letter("・ 渚")).toBe("渚");
  expect(letter("")).toBe("?");
});

describe("the panel's width", () => {
  it("is what the person chose in a wide window", () => {
    expect(panelFit(1536, 500)).toMatchObject({ width: 500, alone: false });
  });

  it("starts narrow enough to leave the window beside it in its full arrangement", () => {
    expect(panelFit(1280)).toMatchObject({ width: 1280 - 48 - 8 - 8 - 844, alone: false });
  });

  it("can still be dragged wider, for a site that needs the room", () => {
    expect(panelFit(1280)).toMatchObject({ most: 1280 - 48 - 8 - 8 - 520 });
    expect(panelFit(1280, 640)).toMatchObject({ width: 640, alone: false });
  });

  it("takes room from the page in a half-screen window", () => {
    expect(panelFit(1024)).toMatchObject({ width: 420, alone: false });
  });

  it("stands alone in a window too small for both", () => {
    expect(panelFit(700).alone).toBe(true);
  });
});

describe("the saved rail", () => {
  it("starts on screen and empty", () => {
    expect(normalizeApps(undefined)).toEqual({
      shown: true,
      side: "left",
      autoHide: false,
      items: [],
    });
  });

  it("drops what is not an app and repairs the rest", () => {
    const good = { id: "a", title: "A", url: "https://a.example/" };
    const saved = normalizeApps({
      side: "top",
      items: [
        good,
        { ...good },
        { id: "b", title: "B", url: "file:///C:/x" },
        { id: "bad id", title: "C", url: "https://c.example/" },
        { ...good, id: "d", width: 5, icon: "https://tracker.example/i.png", muted: "yes" },
        null,
      ],
    });
    expect(saved.side).toBe("left");
    expect(names(saved.items)).toEqual(["a", "d"]);
    expect(saved.items[1]).toMatchObject({ width: APP_WIDTH.min, icon: null, muted: false });
  });

  it("holds no more than the rail has room for", () => {
    const items = Array.from({ length: APP_LIMIT + 6 }, (_, n) => ({
      id: `a${n}`,
      title: "A",
      url: "https://a.example/",
    }));
    expect(normalizeApps({ items }).items).toHaveLength(APP_LIMIT);
  });
});
