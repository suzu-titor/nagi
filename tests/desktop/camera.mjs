// A page that never stands still, and a look at the colours of the window over it.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

/** A page that counts the pictures it draws, as a video would, on a colour of its own. */
const RUNNING = `<!doctype html><title>Harbour camera</title>
  <body style="margin:0;background:rgb(0,90,60);color:#fff;font:20px sans-serif">
  <p id="count">0</p><p id="words">Two dozen waves are enough for most ports.</p>
  <script>
    let n = 0;
    const draw = () => { count.textContent = ++n; requestAnimationFrame(draw); };
    draw();
  </script>`;

export async function camera() {
  const server = createServer((_, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(RUNNING);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** How many pictures the page has drawn so far. */
export const counted = (tab) =>
  tab.evaluate(() => Number(document.querySelector("#count").textContent));

/** The colours of the window as it is on the screen, at points of the interface. */
export async function coloursOf(run, page, points) {
  const file = join(run.output, "colours.png");
  await run.app.screenshot(file);
  return page.evaluate(
    async ([data, points]) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const pen = canvas.getContext("2d");
      pen.drawImage(picture, 0, 0);
      const scale = picture.width / innerWidth;
      return points.map(([x, y]) => [
        ...pen.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3),
      ]);
    },
    [readFileSync(file).toString("base64"), points],
  );
}
export const isPage = ([r, g, b]) => r < 30 && g > 60 && g < 120 && b < 90;
