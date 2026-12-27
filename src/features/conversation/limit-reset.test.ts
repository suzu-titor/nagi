import { describe, expect, it } from "vitest";
import { parseLimitReset } from "./limit-reset";

describe("parseLimitReset", () => {
  it("ignores non-limit errors", () => {
    expect(parseLimitReset("The command exited with code 1.")).toEqual({
      isLimit: false,
      resetAt: null,
      label: null,
    });
  });

  it("recognizes limit messages without an explicit reset time", () => {
    const res = parseLimitReset("Codex reached its usage limit. Try again later.");
    expect(res.isLimit).toBe(true);
    expect(res.resetAt).toBeNull();
  });

  it("parses same-day and next-day HH:MM reset times", () => {
    const morning = new Date(2026, 11, 27, 10, 0, 0).getTime();
    const laterToday = parseLimitReset(
      "Claude reached its usage limit. Try again at 14:30.",
      morning,
    );
    expect(laterToday.isLimit).toBe(true);
    expect(laterToday.resetAt).not.toBeNull();
    expect(new Date(laterToday.resetAt as number).getDate()).toBe(27);
    expect(new Date(laterToday.resetAt as number).getHours()).toBe(14);
    expect(new Date(laterToday.resetAt as number).getMinutes()).toBe(30);

    const evening = new Date(2026, 11, 27, 22, 0, 0).getTime();
    const tomorrow = parseLimitReset("Codex reached its usage limit. Try again at 02:15.", evening);
    expect(tomorrow.isLimit).toBe(true);
    expect(new Date(tomorrow.resetAt as number).getDate()).toBe(28);
    expect(new Date(tomorrow.resetAt as number).getHours()).toBe(2);
  });

  it("parses explicit YYYY-MM-DD HH:MM reset timestamps", () => {
    const now = new Date(2026, 11, 27, 10, 0, 0).getTime();
    const res = parseLimitReset(
      "Codex reached its usage limit. Try again at 2026-12-29 09:00.",
      now,
    );
    expect(res.isLimit).toBe(true);
    const d = new Date(res.resetAt as number);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(29);
    expect(d.getHours()).toBe(9);
  });
});
