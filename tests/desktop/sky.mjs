// The start screen's sky in the real window: every hour and every weather, by a chosen place
// where it is that hour now, and by a kept forecast. Nothing in the app is changed for this,
// and nothing is asked of the internet. Pictures of each go to the output folder.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sunAt } from "../../src/features/sky/sun.ts";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

const LATITUDE = 40;
const CODES = {
  ...{ clear: 0, cloudy: 2, overcast: 3, fog: 45, rain: 61, heavy: 65, snow: 73, thunder: 95 },
};
/** The longitude at which the sun stands this high now, coming up or going down. */
function longitudeFor(altitude, rising) {
  let best = { off: 999 };
  for (let longitude = -180; longitude < 180; longitude += 0.5) {
    const sun = sunAt(Date.now(), LATITUDE, longitude);
    const off = Math.abs(sun.altitude - altitude);
    if (sun.rising === rising && off < best.off) best = { off, longitude };
  }
  assert.ok(best.off < 3, `nowhere has the sun at ${altitude} degrees`);
  return best.longitude;
}
const HOURS = {
  dawn: [1, true],
  day: [24, true],
  dusk: [1, false],
  blue: [-5, false],
  night: [-40, true],
};

part("sky", async ({ run, ui, step }) => {
  const page = () => ui.page();
  /** Any sky: settings and forecast as they would be saved, then the start screen again. */
  const show = async ({ hour, weather, theme = "light", look = {}, greeting = "sky" }) => {
    // Half a degree of longitude, so the forecast is found under the same two decimals.
    const place = { name: "Test Harbour", area: "", latitude: LATITUDE };
    place.longitude = longitudeFor(...HOURS[hour]);
    const settings = await run.app.invoke("settings_load");
    const next = {
      ...{ ...settings, theme, greeting },
      look: { lightTheme: "nagi-light", darkTheme: "nagi-dark", ...look },
      sky: { place, offered: null, noOffers: true },
    };
    await run.app.invoke("settings_save", { settings: next });
    const forecast = {
      ...{ temperature: 4, feelsLike: 1, humidity: 80, wind: 22, code: CODES[weather] },
      ...{ isDay: hour !== "night", days: [], fetchedAt: Date.now() },
    };
    mkdirSync(join(run.data, "newtab"), { recursive: true });
    const key = `${place.latitude.toFixed(2)},${place.longitude.toFixed(2)}`;
    writeFileSync(
      join(run.data, "newtab", "weather.json"),
      JSON.stringify({ [`${key},c`]: forecast, [`${key},f`]: forecast }),
    );
    await page().reload();
    await page().waitForSelector(".gr");
    await until(
      () => page().evaluate(() => document.querySelector(".sky-bank")?.width > 0),
      "the clouds",
    );
  };
  const sky = () =>
    page().evaluate(() => {
      const { tone, kind } = document.querySelector(".sky").dataset;
      return { tone, kind, screen: document.querySelector(".gr").dataset.sky };
    });
  const shot = async (name) => {
    await sleep(500);
    await run.shot(name);
  };

  await step("the sky is dawn, day, dusk and night where the chosen place is", async () => {
    await run.start();
    await run.app.invoke("workspace_open_folder", { path: run.folder("Pier gauge") });
    for (const hour of Object.keys(HOURS)) {
      await show({ hour, weather: "clear" });
      const dark = hour === "night" || hour === "blue" ? "dark" : "light";
      assert.deepEqual(await sky(), { tone: dark, kind: "clear", screen: dark }, hour);
      await shot(`${hour}-clear`);
    }
  });

  await step("each weather is shown, by day and by night", async () => {
    for (const hour of ["day", "night"]) {
      for (const weather of Object.keys(CODES).slice(1)) {
        await show({ hour, weather });
        assert.equal((await sky()).kind, weather);
        await shot(`${hour}-${weather}`);
      }
    }
  });

  await step("rain is drawn again and again, and with less motion only once", async () => {
    /** Whether the window looks different a moment later, with nobody touching it. */
    const moves = async () => {
      const [before, after] = ["before", "after"].map((name) => join(run.root, `${name}.png`));
      await sleep(500);
      await run.app.screenshot(before);
      await run.app.screenshot(after);
      return !readFileSync(before).equals(readFileSync(after));
    };
    await show({ hour: "day", weather: "heavy" });
    const accelerated = await page().evaluate(
      () =>
        !!document
          .createElement("canvas")
          .getContext("webgl2", { failIfMajorPerformanceCaveat: true }),
    );
    // Without a graphics card, as on CI, the sky keeps still on purpose.
    if (accelerated) assert.equal(await moves(), true);
    await show({ hour: "day", weather: "heavy", look: { motion: "less" } });
    // On a busy PC a picture is now and then taken before the window is drawn to the end. Rain
    // that falls would look different every time.
    let still = false;
    for (let i = 0; i < 4 && !still; i++) still = !(await moves());
    assert.equal(still, true);
    await shot("day-heavy-still");
  });

  await step("the Christmas themes bring snow and a light in the window", async () => {
    const look = { lightTheme: "christmas-morning", darkTheme: "christmas-eve" };
    for (const [hour, theme] of [
      ["day", "light"],
      ["night", "light"],
      ["day", "dark"],
      ["night", "dark"],
    ]) {
      await show({ hour, weather: "clear", theme, look });
      assert.equal((await sky()).kind, "snow");
      assert.equal(await page().locator(".sky-sprig").count(), 1);
      await shot(`christmas-${theme}-${hour}`);
    }
  });

  await step("the choice in Settings is followed, and plain has no sky", async () => {
    await show({ hour: "night", weather: "heavy", greeting: "day" });
    assert.deepEqual(await sky(), { tone: "light", kind: "clear", screen: "light" });
    await ui.choose("Appearance", "Sky", "Follows the time");
    await until(async () => (await sky()).tone === "dark", "the night");
    assert.equal((await sky()).kind, "clear");
    await run.shot("settings");
    await ui.choose("Appearance", "Sky", "Plain");
    await until(async () => (await page().locator(".sky").count()) === 0, "no sky");
    const saved = await run.app.invoke("settings_load");
    assert.equal(saved.greeting, "plain");
    await ui.closeSettings();
  });

  await step("no picture of the window is the same as another", () => {
    // The page says what it shows, but only a picture tells what Windows was given.
    const same = new Map();
    for (const file of readdirSync(run.output).filter((name) => name.endsWith(".png"))) {
      const picture = readFileSync(join(run.output, file)).toString("base64");
      assert.equal(same.get(picture), undefined, `${file} is as the one before`);
      same.set(picture, file);
    }
    assert.ok(same.size > 20);
  });

  await step("the same states still hold at 1900 pixels", async () => {
    await run.app.resize(1900, 1000);
    await sleep(400);
    for (const hour of Object.keys(HOURS)) {
      await show({ hour, weather: "clear" });
      await shot(`1900-${hour}-clear`);
    }
    for (const weather of Object.keys(CODES).slice(1)) {
      await show({ hour: "day", weather });
      await shot(`1900-day-${weather}`);
    }
    const look = { lightTheme: "christmas-morning", darkTheme: "christmas-eve" };
    await show({ hour: "night", weather: "clear", theme: "light", look });
    await shot("1900-christmas-night");
    await run.app.resize(1280, 800);
  });

  await step("nothing went wrong, and no forecast was asked for", async () => {
    assert.deepEqual(
      run.app.errors.filter((e) => !/favicon/.test(e)),
      [],
    );
    const kept = JSON.parse(readFileSync(join(run.data, "newtab", "weather.json"), "utf8"));
    assert.ok(Object.values(kept).every((w) => w.temperature === 4));
  });
});
