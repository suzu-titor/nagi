import { chromium } from "playwright-core";
const out = process.env.HOME + "/.cache/nagi/d/";
const b = await chromium.launch({ channel: "chrome", headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 });
p.on("pageerror", (e) => console.log("ERR", e.message));
const seen = () => p.evaluate(() => { const el = document.querySelector(".sh-peek > .ui-drawer-panel"); if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
async function go(name, q, path, away) {
  await p.goto("http://localhost:5317/?theme=dark&open=browse&" + q); await p.waitForSelector(".sh-edge"); await p.waitForTimeout(1200);
  await p.evaluate(() => { window.__log = []; const step = () => { const el = document.querySelector(".sh-peek > .ui-drawer-panel"); const r = el?.getBoundingClientRect(); const v = r ? Math.round(r.left) : null; if (__log.at(-1)?.[1] !== v) __log.push([Math.round(performance.now()), v]); requestAnimationFrame(step); }; step(); });
  for (const at of path) await p.mouse.move(...at, { steps: 8 });
  await p.waitForTimeout(700); const o = await seen(); await p.screenshot({ path: out + name + ".png" });
  await p.mouse.move(...away, { steps: 5 }); await p.waitForTimeout(900);
  const log = await p.evaluate(() => { const l = __log; const t = l[0][0]; return l.map(([a, v]) => `${a - t}:${v}`).join(" "); });
  console.log(name, "out", o, "after", await seen(), "\n ", log);
}
await go("left", "tabs=top&compact=1", [[300, 400], [2, 400]], [800, 400]);
await go("right-rim", "tabs=right&compact=1&apps=right", [[1000, 600], [1438, 600]], [500, 400]);
await go("right-blank", "tabs=right&compact=1&apps=right", [[1000, 600], [1415, 600]], [500, 400]);
await go("right-sliver", "tabs=right&compact=1&apps=right", [[1000, 600], [1392, 600]], [500, 400]);
await go("left-both", "tabs=left&compact=1&apps=left", [[800, 600], [20, 600]], [800, 400]);
await b.close();
