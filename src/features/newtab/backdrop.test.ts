import { describe, expect, it } from "vitest";
import { contrast, mix } from "../../lib/colour";
import { brightened, figures, GRADIENTS, paint, samples, solidEnough } from "./backdrop";

const reads = (ink: string, under: string[]) => Math.min(...under.map((u) => contrast(ink, u)));

describe("words over a backdrop", () => {
  it("read on each of the six gradients, at any brightness", () => {
    expect(GRADIENTS).toHaveLength(6);
    for (const gradient of GRADIENTS) {
      for (const brightness of [0.3, 0.7, 1, 1.5]) {
        const painted = paint(samples(gradient.colors.map((c) => brightened(c, brightness))));
        expect(
          reads(painted.ink, painted.under),
          `${gradient.name} ${brightness}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("need no shade on a plain colour and get some on a busy picture", () => {
    expect(paint(["#e9e6df"]).shade).toBeNull();
    expect(paint(["#101418"]).ink).toBe("#ffffff");
    const busy = paint(["#000000", "#ffffff", "#808080"]);
    expect(busy.shade?.alpha).toBeGreaterThan(0.3);
    expect(reads(busy.ink, busy.under)).toBeGreaterThanOrEqual(4.5);
  });

  it("make a widget background solid enough to read on, and no more", () => {
    const [ink, surface] = ["#181818", "#ffffff"];
    expect(solidEnough(0, ink, surface, ["#000000"])).toBe(0);
    expect(solidEnough(0.3, ink, surface, ["#eeeeee"])).toBe(0.3);
    const fill = solidEnough(0.2, ink, surface, ["#000000"]);
    expect(fill).toBeGreaterThan(0.2);
    expect(fill).toBeLessThan(0.8);
    expect(contrast(ink, mix("#000000", surface, fill))).toBeGreaterThanOrEqual(4.5);
  });

  it("move a chosen clock colour only when it would be lost", () => {
    expect(figures("#1f6b5c", 1, ["#fafaf9"])).toEqual({
      colour: "#1f6b5c",
      opacity: 1,
      moved: false,
    });
    const faint = figures("#eeeeee", 0.4, ["#fafaf9"]);
    expect(faint.moved).toBe(true);
    expect(contrast(mix("#fafaf9", faint.colour, faint.opacity), "#fafaf9")).toBeGreaterThanOrEqual(
      3,
    );
  });
});
