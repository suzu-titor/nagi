import { describe, expect, it } from "vitest";

// @ts-expect-error: the app has no Node types, and only this test reads files.
const { readFileSync, readdirSync } = await import("node:fs");

function sources(dir: string, type = ".tsx"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(
    (entry: { name: string; isDirectory(): boolean }) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sources(path, type);
      return entry.name.endsWith(type) ? [readFileSync(path, "utf8") as string] : [];
    },
  );
}

describe("what themes change in other features' parts", () => {
  it("names only classes that something still draws", () => {
    const css = readFileSync("src/features/themes/app.css", "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const classes = new Set([...css.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1] as string));
    const code = [...sources("src/features"), ...sources("src/ui")].join("\n");
    const gone = [...classes].filter((name) => !new RegExp(`[\\s"'\`]${name}[\\s"'\`]`).test(code));
    expect(gone).toEqual([]);
  });
});

/** Selector and body of every innermost rule, comments aside. */
const rules = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: (m[1] as string).split(",").map((s) => s.trim()),
    body: m[2] as string,
  }));

describe("Motion set to Less", () => {
  it("stops every animation that would otherwise loop", () => {
    const looping = sources("src", ".css")
      .flatMap(rules)
      .filter((rule) => /animation:[^;]*\binfinite\b/.test(rule.body))
      .flatMap((rule) => rule.selectors);
    const stopped = rules(readFileSync("src/styles/motion.css", "utf8"))
      .filter((rule) => /animation:\s*none/.test(rule.body))
      .flatMap((rule) => rule.selectors);
    expect(looping.length).toBeGreaterThan(0);
    expect(looping.filter((s) => !stopped.includes(`:root[data-motion="less"] ${s}`))).toEqual([]);
  });
});

describe("what reduced motion leaves out", () => {
  it("is left out for those who chose Less here too", () => {
    const REDUCE = /@media \(prefers-reduced-motion: reduce\) \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;
    const asked = sources("src/features", ".css")
      .map((css) => css.replace(/\/\*[\s\S]*?\*\//g, ""))
      .flatMap((css) => [...css.matchAll(REDUCE)].flatMap((m) => rules(m[1] as string)))
      .flatMap((rule) => rule.selectors);
    const here = rules(readFileSync("src/styles/motion.css", "utf8")).flatMap((r) => r.selectors);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((s) => !here.includes(`:root[data-motion="less"] ${s}`))).toEqual([]);
  });
});

describe("the short name every part begins its classes with", () => {
  it("belongs to one feature, as all style sheets are loaded together", () => {
    const owners = new Map<string, Set<string>>();
    for (const dir of readdirSync("src/features") as string[]) {
      // Themes restyle the parts of others on purpose.
      if (dir.includes(".") || dir === "themes") continue;
      for (const css of sources(`src/features/${dir}`, ".css")) {
        for (const [, name] of css.matchAll(/^\.([a-z]{2,3}) \{/gm)) {
          owners.set(name as string, (owners.get(name as string) ?? new Set()).add(dir));
        }
      }
    }
    expect(owners.get("md")).toEqual(new Set(["markdown"]));
    expect([...owners].filter(([, dirs]) => dirs.size > 1).map(([name]) => name)).toEqual([]);
  });
});
