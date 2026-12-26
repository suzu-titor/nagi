// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Field, FieldKind } from "../../../lib/contracts";
import { COLOURS } from "../library/choices";
import { convert, nextColor, numberFrom, read, says, withOptionsFrom } from "./values";

// @ts-expect-error: the app has no Node types, and only a test reads a file.
const { readFileSync } = await import("node:fs");

const field = (kind: FieldKind, names: string[] = []): Field => ({
  id: "field001",
  name: "It",
  kind,
  options: names.map((name) => ({ id: `id-${name}`, name, color: "slate" })),
});

describe("numbers", () => {
  it("reads them as people write them", () => {
    const written = { "12": 12, "-3.5": -3.5, "3,5": 3.5, "1,200": 1200, "1 200": 1200, "0": 0 };
    for (const [text, number] of Object.entries(written)) expect(numberFrom(text)).toBe(number);
    for (const text of ["", "-", "12 m", "1,2,3", "1e999"]) {
      expect(numberFrom(text)).toBeUndefined();
    }
  });
});

describe("a value that no longer fits", () => {
  it("is not shown", () => {
    expect(read(field("number"), "soon")).toBeUndefined();
    expect(read(field("date"), "2026-02-31")).toBeUndefined();
    expect(read(field("choice", ["Open"]), "id-Gone")).toBeUndefined();
    expect(read(field("choices", ["Open"]), ["id-Gone", "id-Open"])).toEqual(["id-Open"]);
  });
});

describe("another kind", () => {
  const names = ["Open", "Done"];
  it("keeps what still fits", () => {
    const [one, some] = [field("choice", names), field("choices", names)];
    expect(convert(one, field("text", names), "id-Done")).toBe("Done");
    expect(convert(some, field("text", names), ["id-Open", "id-Done"])).toBe("Open, Done");
    expect(convert(one, some, "id-Done")).toEqual(["id-Done"]);
    expect(convert(some, one, ["id-Done", "id-Open"])).toBe("id-Done");
    expect(convert(field("text"), field("number"), "42")).toBe(42);
    expect(convert(field("number"), field("text"), 42)).toBe("42");
    expect(convert(field("text"), field("date"), "2026-12-26")).toBe("2026-12-26");
    expect(convert(field("check"), field("text"), true)).toBe("Yes");
    expect(convert(field("text"), field("check"), "yes")).toBe(true);
    expect(convert(one, field("number", names), "id-Done")).toBeUndefined();
  });

  it("makes options from what was written, and never a second one of the same name", () => {
    let n = 0;
    const id = () => `made-${++n}`;
    const to = withOptionsFrom(
      field("choices", ["Red"]),
      field("text"),
      ["red, Green", "green"],
      id,
    );
    expect(to.options.map((o) => o.name)).toEqual(["Red", "Green"]);
    expect(convert(field("text"), to, "Green, red")).toEqual(["made-1", "id-Red"]);
  });
});

it("says values in words", () => {
  expect(says(field("choices", ["A", "B"]), ["id-B", "id-A"])).toBe("B, A");
  expect(says(field("date"), "2019-05-03")).toContain("2019");
});

it("never gives an option blue by itself", () => {
  const options: Field["options"] = [];
  for (let i = 0; i < 20; i++)
    options.push({ id: `${i}`, name: `${i}`, color: nextColor(options) });
  expect(options.some((o) => o.color === "blue")).toBe(false);
  expect(new Set(options.map((o) => o.color)).size).toBe(7);
});

describe("tags in every colour", () => {
  const file = (path: string): string => readFileSync(`src/${path}`, "utf8");
  const tokens = file("styles/tokens.css");
  const [light = "", dark = ""] = tokens.split(':root[data-theme="dark"] {');
  const [wash = 0, darkWash = 0] = [
    ...file("features/notebook/props/props.css").matchAll(/--wash: (\d+)%/g),
  ].map((m) => Number(m[1]));
  const hex = (css: string, name: string) => {
    const found = new RegExp(`--${name}: #([0-9a-f]{6})`).exec(css)?.[1] ?? "";
    return [0, 2, 4].map((i) => Number.parseInt(found.slice(i, i + 2), 16));
  };
  const light1 = (rgb: number[]) => {
    const [r = 0, g = 0, b = 0] = rgb
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  it.each([
    ["light", light, wash],
    ["dark", dark, darkWash],
  ] as const)("can be read in the %s theme", (_, css, part) => {
    expect(part).toBeGreaterThan(0);
    for (const { value } of COLOURS) {
      const dye = hex(light, `cover-${value}`);
      const under = hex(css, "surface").map((v, i) => v + ((dye[i] as number) - v) * (part / 100));
      const [low = 0, high = 0] = [light1(hex(css, "ink")), light1(under)].sort((a, b) => a - b);
      expect((high + 0.05) / (low + 0.05), value).toBeGreaterThan(4.5);
    }
  });
});
