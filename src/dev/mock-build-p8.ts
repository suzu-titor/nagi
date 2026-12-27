/** Made-up answers for pointing at a page. The mock page can be clicked. Development only. */
import { emit } from "@tauri-apps/api/event";
import type { Picked } from "../lib/commands/pick";
import type { Handlers } from "./mock-tools";

let on: { id: string; region: boolean } | null = null;
let chosen: Element | null = null;

const page = () => [...document.querySelectorAll(".mk-page")].find((p) => p.clientWidth > 0);

function pictureOf(width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.fillStyle = "#f1f1ef";
    pen.fillRect(0, 0, width, height);
    pen.fillStyle = "#8d8d89";
    for (let y = 8; y < height - 6; y += 12) pen.fillRect(8, y, width * 0.7, 5);
  }
  return canvas.toDataURL();
}

function tell(): void {
  const pane = page()?.parentElement?.querySelector("[data-page-id]") ?? page();
  if (!on || !chosen || !pane) return;
  const box = chosen.getBoundingClientRect();
  const from = pane.getBoundingClientRect();
  const picked: Picked = {
    tabId: on.id,
    url: "http://localhost:5173/",
    name: chosen.localName,
    selector: `main > ${chosen.localName}`,
    html: `<${chosen.localName}>${chosen.textContent ?? ""}</${chosen.localName}>`,
    styles: `size: ${Math.round(box.width)} x ${Math.round(box.height)} px`,
    text: (chosen.textContent ?? "").trim(),
    spot: { x: box.x - from.x, y: box.y - from.y, width: box.width, height: box.height },
    picture: pictureOf(160, 60),
    region: on.region,
  };
  void emit("pick:picked", picked);
}

document.addEventListener(
  "click",
  (e) => {
    const at = e.target as Element;
    if (!on || !at.closest(".mk-page")) return;
    e.preventDefault();
    e.stopPropagation();
    chosen = at;
    tell();
  },
  true,
);

export const buildP8Handlers: Handlers = {
  pick_start: ({ id, mode }) => {
    on = { id, region: mode === "region" };
    return null;
  },
  pick_end: () => {
    on = null;
    chosen = null;
    return null;
  },
  pick_step: ({ to }) => {
    const all = [...(page()?.querySelectorAll("h1, h2, p, article") ?? [])];
    const at = chosen ? all.indexOf(chosen) : -1;
    if (to === "parent" && chosen?.parentElement?.closest(".mk-page"))
      chosen = chosen.parentElement;
    else if (to === "child" && chosen?.firstElementChild) chosen = chosen.firstElementChild;
    else chosen = all[(at + (to === "previous" ? -1 : 1) + all.length) % all.length] ?? null;
    tell();
    return null;
  },
};
