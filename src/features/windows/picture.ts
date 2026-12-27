/**
 * Draws what is taken out of a window as it looks, for the core to show under the pointer. A
 * page always lies over the interface, and the interface ends at the window's edge, so nothing
 * here could show it itself.
 */
import type { CarryPicture } from "../../lib/commands/windows";

/** A colour of the theme as the browser reads it, whatever way it is written. */
export function colourOf(name: string): string {
  const probe = document.createElement("i");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}

/** The nearest `#rrggbb`. Transparency is over white paper, which no theme's ground has. */
export function hexOf(colour: string): string {
  const paper = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!paper) return "#f5f5f4";
  paper.fillStyle = "#fff";
  paper.fillRect(0, 0, 1, 1);
  paper.fillStyle = colour;
  paper.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paper.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function base64(bytes: Uint8ClampedArray): string {
  const own = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const quick = (own as { toBase64?: () => string }).toBase64;
  if (quick) return quick.call(own);
  let text = "";
  for (let i = 0; i < own.length; i += 0x8000) {
    text += String.fromCharCode(...own.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

/** Room around the thing for its shadow. */
const MARGIN = 26;
type Paper = CanvasRenderingContext2D;

function drawn(
  size: { width: number; height: number; radius: number },
  colour: string | ((paper: Paper) => string | CanvasGradient),
  grip: [number, number],
  inside: (paper: Paper) => void,
): CarryPicture | null {
  const scale = devicePixelRatio;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((size.width + 2 * MARGIN) * scale);
  canvas.height = Math.ceil((size.height + 2 * MARGIN) * scale);
  const paper = canvas.getContext("2d", { willReadFrequently: true });
  if (!paper) return null;
  paper.scale(scale, scale);
  paper.translate(MARGIN, MARGIN);
  const fill = typeof colour === "string" ? colour : colour(paper);
  const outline = () => {
    paper.beginPath();
    paper.roundRect(0, 0, size.width, size.height, size.radius);
  };
  for (const [blur, down, dark] of [
    [22, 9, 0.22],
    [4, 1, 0.16],
  ] as const) {
    paper.save();
    paper.shadowColor = `rgb(0 0 0 / ${dark})`;
    paper.shadowBlur = blur * scale;
    paper.shadowOffsetY = down * scale;
    paper.fillStyle = fill;
    outline();
    paper.fill();
    paper.restore();
  }
  paper.save();
  outline();
  paper.clip();
  // The shadow of a clear colour would show through.
  paper.fillStyle = fill;
  paper.fillRect(0, 0, size.width, size.height);
  inside(paper);
  paper.restore();
  const px = (v: number) => Math.round(v * scale);
  return {
    ...{ width: canvas.width, height: canvas.height },
    pixels: base64(paper.getImageData(0, 0, canvas.width, canvas.height).data),
    grip: [px(MARGIN + grip[0]), px(MARGIN + grip[1])],
    card: [px(MARGIN), px(MARGIN), px(size.width), px(size.height)],
    radius: px(size.radius),
  };
}

const font = (size: number, weight = 500) =>
  `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;

/** As much of the text as there is room for. */
function short(paper: Paper, text: string, room: number): string {
  if (paper.measureText(text).width <= room) return text;
  const letters = [...text];
  while (letters.length && paper.measureText(`${letters.join("")}…`).width > room) letters.pop();
  return `${letters.join("").trimEnd()}…`;
}

const CARD = { width: 268, height: 184, radius: 12 };
const HEAD = 36;
/** Where a tab is held, which is also where its window comes out under the pointer. */
const GRIP: [number, number] = [76, 20];

export interface TabLook {
  title: string;
  /** Its icon, loaded, or the letter that stands for it. */
  icon: HTMLImageElement | null;
  letter: string;
  page: HTMLImageElement | null;
}

/** A tab as the small window that it becomes: its name, and the page once there is a picture. */
export function tabPicture({ title, icon, letter, page }: TabLook): CarryPicture | null {
  return drawn(CARD, colourOf("--raised"), GRIP, (paper) => {
    const middle = HEAD / 2;
    if (icon) {
      paper.imageSmoothingQuality = "high";
      paper.drawImage(icon, 12, middle - 8, 16, 16);
    } else {
      paper.fillStyle = colourOf("--track");
      paper.beginPath();
      paper.roundRect(12, middle - 8, 16, 16, 5);
      paper.fill();
      paper.fillStyle = colourOf("--ink-2");
      paper.font = font(10, 600);
      paper.textAlign = "center";
      paper.textBaseline = "middle";
      paper.fillText(letter, 20, middle + 0.5);
    }
    paper.fillStyle = colourOf("--ink");
    paper.font = font(13);
    paper.textAlign = "left";
    paper.textBaseline = "middle";
    paper.fillText(short(paper, title, CARD.width - 48), 36, middle + 0.5);
    const sheet = { x: 5, y: HEAD, width: CARD.width - 10, height: CARD.height - HEAD - 5 };
    paper.beginPath();
    paper.roundRect(sheet.x, sheet.y, sheet.width, sheet.height, CARD.radius - 4);
    paper.clip();
    paper.fillStyle = colourOf("--surface");
    paper.fillRect(sheet.x, sheet.y, sheet.width, sheet.height);
    if (!page?.naturalWidth) return;
    // The top of the page, as wide as the sheet.
    const by = sheet.width / page.naturalWidth;
    const tall = Math.min(page.naturalHeight, sheet.height / by);
    paper.drawImage(
      ...([page, 0, 0, page.naturalWidth, tall] as const),
      ...([sheet.x, sheet.y, sheet.width, tall * by] as const),
    );
  });
}

/** What the switch between the three is made of: a gradient, or one colour in a plain theme. */
function switchFill(paper: Paper, height: number): string | CanvasGradient {
  const probe = document.createElement("i");
  probe.style.background = "var(--float-fill)";
  document.body.append(probe);
  const { backgroundImage, backgroundColor } = getComputedStyle(probe);
  probe.remove();
  if (backgroundImage === "none") return backgroundColor;
  const fill = paper.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, colourOf("--float-top"));
  fill.addColorStop(1, colourOf("--float-bottom"));
  return fill;
}

/** Browse, Research or Build as the button it is lifted from, a little larger. */
export function modePicture(label: string, from: DOMRect): CarryPicture | null {
  const width = Math.round(from.width * 1.14 + 10);
  const height = Math.round(from.height * 1.14 + 4);
  const size = { width, height, radius: height / 2 };
  const fill = (paper: Paper) => switchFill(paper, height);
  return drawn(size, fill, [width / 2, height / 2], (paper) => {
    paper.strokeStyle = colourOf("--float-line");
    paper.lineWidth = 2;
    paper.beginPath();
    paper.roundRect(0, 0, width, height, size.radius);
    paper.stroke();
    paper.fillStyle = colourOf("--float-ink");
    paper.font = font(13.5);
    paper.textAlign = "center";
    paper.textBaseline = "middle";
    paper.fillText(label, width / 2, height / 2 + 0.5);
  });
}

/** Loads a picture that is written out in its address. Others could not be read again. */
export async function loaded(src: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!src?.startsWith("data:image/")) return null;
  const picture = new Image();
  picture.src = src;
  return picture.decode().then(
    () => picture,
    () => null,
  );
}
