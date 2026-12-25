import { describe, expect, it } from "vitest";
import { contrast } from "./colour";
import {
  COLOUR_NAMES,
  normalizeThemes,
  parseTheme,
  repairTheme,
  type Theme,
  ThemeError,
  writeTheme,
} from "./theme";

const colors = {
  chrome: "#e4e4e2",
  sidebar: "#e4e4e2",
  surface: "#fafaf9",
  field: "#eeeeec",
  raised: "#ffffff",
  ink: "#181818",
  accent: "#242424",
  onAccent: "#ffffff",
  float: "#323233",
  floatInk: "#f5f5f5",
  page: "#f6f4ee",
};
const theme: Theme = {
  id: "mine",
  name: "Mine",
  author: "",
  base: "light",
  colors,
  backdrop: [],
};
const file = (changes: Record<string, unknown> = {}, outer: Record<string, unknown> = {}) =>
  JSON.stringify({ nagiTheme: 1, theme: { ...theme, ...changes }, ...outer });
const painted = (changes: Partial<typeof colors>) => file({ colors: { ...colors, ...changes } });

const refused = (text: string, reason: RegExp) => {
  expect(() => parseTheme(text)).toThrow(ThemeError);
  expect(() => parseTheme(text)).toThrow(reason);
};

describe("a theme file", () => {
  it("comes back as it was written", () => {
    const read = parseTheme(writeTheme(theme));
    expect(read).toEqual({ theme, notices: [] });
  });

  it("may leave out the id, the author and the backdrop", () => {
    const { id, author, backdrop, ...rest } = theme;
    const read = parseTheme(JSON.stringify({ nagiTheme: 1, theme: rest }));
    expect(read.theme).toEqual({ ...theme, id: "", author: "", backdrop: [] });
  });

  it("may start with a byte order mark, as Notepad writes it", () => {
    expect(parseTheme(`\uFEFF${file()}`).theme.name).toBe("Mine");
  });

  it("refuses styles, scripts and addresses where a colour belongs", () => {
    for (const value of [
      "url(https://evil.example/x.png)",
      "#fff",
      "#ffffff;}body{display:none",
      "#ffffff}*{background:url(x)",
      "red",
      "var(--ink)",
      "expression(alert(1))",
      "<script>alert(1)</script>",
      "#ffffff\n",
      "rgb(0,0,0)",
    ]) {
      refused(painted({ chrome: value }), /colour "chrome" must be a colour/);
      refused(file({ backdrop: ["#000000", value] }), /Backdrop colour 2 must be a colour/);
    }
  });

  it("refuses anything it does not know, whatever it is called", () => {
    refused(file({ css: "body{}" }), /does not know: "css"/);
    refused(file({ script: "alert(1)" }), /does not know: "script"/);
    refused(file({}, { extra: 1 }), /does not know: "extra"/);
    refused(painted({ link: "#000000" } as never), /does not know: "link"/);
    for (const key of ["__proto__", "constructor", "prototype", "toString"]) {
      const sly = `{"nagiTheme":1,"theme":{"${key}":{"polluted":true},${file().slice(24)}`;
      refused(sly, /does not know|not a theme file/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses other shapes with a reason", () => {
    refused("", /could not be read as JSON/);
    refused("body { color: red }", /could not be read as JSON/);
    refused("[]", /The file is missing or is not/);
    refused("null", /The file is missing or is not/);
    refused('{"nagiTheme":2,"theme":{}}', /newer version/);
    refused('{"nagiTheme":1}', /The theme is missing/);
    refused(file({ colors: [] }), /list of colours/);
    refused(file({ base: "sepia" }), /base must be/);
    refused(file({ name: "" }), /name is empty/);
    refused(file({ name: 7 }), /name must be text/);
    refused(file({ name: "n".repeat(41) }), /longer than 40/);
    refused(file({ name: "two\nlines" }), /cannot be shown/);
    refused(file({ author: "a\u202Egnp.exe" }), /cannot be shown/);
    refused(file({ id: "../../x" }), /id may only have/);
    refused(file({ backdrop: ["#000000"] }), /two or three/);
    refused(file({ backdrop: ["#000000", "#000000", "#000000", "#000000"] }), /two or three/);
    const { float, ...missing } = colors;
    refused(file({ colors: missing }), /colour "float"/);
  });

  it("refuses huge input before reading it", () => {
    refused(file({ name: "x".repeat(70_000) }), /larger than 64 KB/);
    refused(`{"nagiTheme":1,"theme":${"[".repeat(65_000)}`, /JSON/);
    refused(
      `{"nagiTheme":1,"theme":${"[".repeat(30_000)}${"]".repeat(30_000)}}`,
      /theme is missing/i,
    );
  });

  it("keeps a name with markup as the plain words it is", () => {
    expect(parseTheme(file({ name: "<img src=x onerror=1>" })).theme.name).toBe(
      "<img src=x onerror=1>",
    );
  });
});

describe("making a theme readable", () => {
  it("leaves a readable theme alone", () => {
    expect(repairTheme(theme)).toEqual({ theme, notices: [] });
  });

  it("changes only what cannot be read, and says what", () => {
    const { theme: fixed, notices } = parseTheme(painted({ ink: "#f0f0f0" }));
    expect(contrast(fixed.colors.ink, fixed.colors.chrome)).toBeGreaterThanOrEqual(4.5);
    expect(notices).toEqual(["Changed the text colour so it can be read."]);
    expect({ ...fixed.colors, ink: colors.ink }).toEqual(colors);
  });

  it("takes light or dark from the pages, not from the label", () => {
    const { theme: fixed, notices } = parseTheme(file({ base: "dark" }));
    expect(fixed.base).toBe("light");
    expect(notices[0]).toMatch(/calls itself dark/);
  });

  it("repairs whatever colours it is given", () => {
    // A fixed series, so a failure can be run again.
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return `#${(seed % 0x1000000).toString(16).padStart(6, "0")}`;
    };
    for (let i = 0; i < 400; i += 1) {
      const wild = {
        ...theme,
        colors: Object.fromEntries(COLOUR_NAMES.map((n) => [n, random()])) as typeof colors,
        backdrop: [random(), random(), random()],
      };
      const { theme: fixed } = repairTheme(wild);
      const c = fixed.colors;
      for (const under of [c.chrome, c.sidebar, c.surface, c.field, c.raised]) {
        expect(contrast(c.ink, under)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.accent, c.surface)).toBeGreaterThanOrEqual(3);
      // Repairing twice changes nothing more.
      expect(repairTheme(fixed)).toEqual({ theme: fixed, notices: [] });
    }
  });
});

describe("saved themes", () => {
  it("drops what no longer makes sense and keeps the rest", () => {
    const saved = [
      theme,
      { ...theme, id: "mine" },
      { ...theme, id: "bad", colors: { ...colors, ink: "url(x)" } },
      { ...theme, id: "" },
      "nonsense",
      null,
      { ...theme, id: "other", name: "Other" },
    ];
    expect(normalizeThemes(saved).map((t) => t.id)).toEqual(["mine", "other"]);
    expect(normalizeThemes("x")).toEqual([]);
  });
});
