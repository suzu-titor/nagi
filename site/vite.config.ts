import { copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The website. It borrows the app's sky, fonts and pictures, and is built on its own. */
export default defineConfig({
  root: here("."),
  // Works at any address, also under /nagi/.
  base: "./",
  build: {
    outDir: here("../dist-site"),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 0,
  },
  worker: { format: "es" },
  plugins: [
    {
      name: "nagi-mark",
      transformIndexHtml(html) {
        const mark = readFileSync(here("../assets/brand/nagi.svg"), "utf8");
        const shape = mark.slice(mark.indexOf(">") + 1, mark.lastIndexOf("</svg>"));
        const plain = shape.replace(/ id="\w+"/g, "");
        return html.replace(
          "<!-- mark -->",
          `<symbol id="nagi" viewBox="0 0 358.1 191.6">${plain}</symbol>`,
        );
      },
      closeBundle() {
        copyFileSync(here("../THIRD_PARTY_NOTICES.md"), here("../dist-site/notices.txt"));
      },
    },
  ],
});
