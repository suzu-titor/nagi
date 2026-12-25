import { describe, expect, it } from "vitest";
import { scaleValue } from "./scale-css";

const text = (px: number) => `calc(${px}px * var(--text-scale, 1))`;
const corner = (px: number) => `calc(${px}px * var(--corner-scale, 1))`;

describe("the build step for text size and corners", () => {
  it("scales written font sizes, and leaves line heights and tokens", () => {
    expect(scaleValue("font-size", "16px")).toBe(text(16));
    expect(scaleValue("font-size", "var(--text-m)")).toBe("var(--text-m)");
    expect(scaleValue("font", "500 22px / 1.2 var(--font-serif)")).toBe(
      `500 ${text(22)} / 1.2 var(--font-serif)`,
    );
    expect(scaleValue("font", "400 13px / 32px var(--font-ui)")).toBe(
      `400 ${text(13)} / 32px var(--font-ui)`,
    );
    expect(scaleValue("font", "var(--read)")).toBe("var(--read)");
  });

  it("scales written corners, but not circles, capsules or sums on tokens", () => {
    expect(scaleValue("border-radius", "3px 7px 7px 3px")).toBe([3, 7, 7, 3].map(corner).join(" "));
    expect(scaleValue("border-top-left-radius", "8px")).toBe(corner(8));
    expect(scaleValue("border-radius", "50%")).toBe("50%");
    expect(scaleValue("border-radius", "999px")).toBe("999px");
    expect(scaleValue("border-radius", "0")).toBe("0");
    expect(scaleValue("border-radius", "calc(var(--radius-menu) - 6px)")).toBe(
      "calc(var(--radius-menu) - 6px)",
    );
    expect(scaleValue("padding", "12px")).toBe("12px");
  });
});
