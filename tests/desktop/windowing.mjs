// Nagi's windows beside the main one, for the tests about them.
import { sleep, until } from "./app.mjs";
import { screen } from "./ui.mjs";

/** What a window is called in the taskbar. */
export const named = (name) => `${name} - nagi`;

export function windowsOf(run) {
  const app = () => run.app;
  const list = (page) => page.getByRole("list", { name: "Tabs" });
  const row = (page, name) => list(page).getByRole("button", { name, exact: true });
  const titles = (page) =>
    list(page)
      .locator("[data-tab]")
      .evaluateAll((all) => all.map((el) => el.title));
  const mode = (page, name) => page.locator("[data-modes]").getByRole("radio", { name });
  /** Waits for these windows, and no others, beside the main one. */
  const windows = (...expected) =>
    until(
      async () => {
        const now = (await app().windowNames()).filter((name) => name !== "nagi").sort();
        const same = JSON.stringify(now) === JSON.stringify(expected.map(named).sort());
        if (!same) throw new Error(`they are ${now.join(", ") || "none"}`);
        return (await app().others()).length === expected.length;
      },
      `the windows ${expected.join(", ") || "to go"}`,
    );
  /** The interface of the only other window, once it shows something. */
  const other = async () => {
    const page = await until(async () => (await app().others())[0], "another window");
    page.setDefaultTimeout(15_000);
    // The debugging port can say nothing for many seconds while a new engine joins it, though
    // both windows go on drawing and answering all that time.
    await page.waitForSelector(".sh", { timeout: 45_000 });
    return page;
  };
  /** An interface is exactly as large as its window, also when that is not what was asked for. */
  const fills = (page, name) =>
    until(
      async () => {
        const [width, height] = await app().insideOf(name);
        const seen = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
        const off = [seen[0] * seen[2] - width, seen[1] * seen[2] - height];
        if (off.some((by) => Math.abs(by) > 2)) {
          const kids = await app().kids(name);
          throw new Error(
            `it is off by ${off}; client ${width}x${height}; view ${seen.join("x")}; ${kids.replaceAll("\n", " | ")}`,
          );
        }
        return true;
      },
      `the interface to fill ${name ?? "the main window"}`,
    );
  const middle = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + Math.min(50, box.width / 2), y: box.y + box.height / 2 };
  };
  /** Takes hold of something and lets go of it at a point of its window. */
  const pull = async (page, locator, to, { hold = 0, before } = {}) => {
    const from = await middle(locator);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    if (hold) await sleep(hold);
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    // The picture that follows the pointer is drawn one move after the other.
    await sleep(400);
    await before?.();
    await page.mouse.up();
  };
  /** Where a place of one window is, seen from another. */
  const across = async (from, to, at) => {
    const corner = (page) => page.evaluate(() => [screenX, screenY]);
    const [a, b] = [await corner(from), await corner(to)];
    return { x: at.x + b[0] - a[0], y: at.y + b[1] - a[1] };
  };
  /** Chooses a mode in the window that has it, and waits for it. */
  const goes = async (page, name) => {
    await mode(page, name).click();
    const chosen = async () => (await mode(page, name).getAttribute("aria-checked")) === "true";
    await until(chosen, `${name} to be shown`);
  };
  /** Everything ui.mjs finds in the main window, for another one. */
  const inside = (page) => screen({ app: Object.create(run.app, { ui: { value: page } }) });
  return { fills, list, row, titles, mode, windows, other, middle, pull, across, goes, inside };
}
