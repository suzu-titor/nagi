import { backdrop, type View, type Weather } from "./sky";

const root = document.documentElement;
const one = <T extends Element>(name: string) => document.querySelector(name) as T;
const many = <T extends Element>(name: string, from: ParentNode = document) => [
  ...from.querySelectorAll<T>(name),
];
const still = matchMedia("(prefers-reduced-motion: reduce)");

/* The page is one day. Each part has its hour, and between two of them the time passes. */
interface Part {
  el: HTMLElement;
  days: [from: number, to: number];
  sea: number;
}
const parts: Part[] = many<HTMLElement>("[data-day]").map((el) => {
  const [from = 0, to = from] = (el.dataset.day ?? "").split(" ").map(Number);
  return { el, days: [from, to], sea: Number(el.dataset.sea) };
});
/** On a phone the words need more room above the water. */
const seaOf = ({ sea }: Part) => (sea < 0.77 && innerWidth <= 720 ? 0.78 : sea);
const within = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => v * v * (3 - 2 * v);

let weather: Weather = "clear";
function view(): View {
  const tall = innerHeight;
  const middle = scrollY + tall / 2;
  // How far on either side of a border the hour changes.
  const reach = tall * 0.42;
  const last = parts.length - 1;
  const at = parts.findIndex(
    ({ el }, i) => i === last || middle < el.offsetTop + el.offsetHeight + reach,
  );
  const now = parts[at] as Part;
  const next = parts[at + 1];
  const [top, end] = [now.el.offsetTop, now.el.offsetTop + now.el.offsetHeight];
  const through = within((middle - top - reach) / Math.max(1, end - top - 2 * reach));
  const day = now.days[0] + (now.days[1] - now.days[0]) * through;
  const by = next ? ease(within((middle - end + reach) / (2 * reach))) : 0;
  return {
    day: next ? day + (next.days[0] - day) * by : day,
    horizon: next ? seaOf(now) + (seaOf(next) - seaOf(now)) * by : seaOf(now),
    weather,
  };
}

const sky = backdrop(
  one<HTMLElement>(".sky"),
  view(),
  () => still.matches,
  (paint) => {
    root.dataset.tone = paint.tone;
    root.style.setProperty("--ink", paint.ink);
    one<HTMLMetaElement>('meta[name="theme-color"]').content = paint.sky[0];
  },
);

/* The working day: which of the three is on, by how far the page has come. */
const stage = one<HTMLElement>(".stage");
const modes = one<HTMLElement>(".modes");
const kinds = many<HTMLAnchorElement>("a", modes);
const words = many<HTMLElement>(".words article");
const shots = many<HTMLElement>(".shots img");
let on = 0;
function turn() {
  const far = (scrollY - stage.offsetTop) / Math.max(1, stage.offsetHeight - innerHeight);
  const now = far < 0.27 ? 0 : far < 0.73 ? 1 : 2;
  if (now === on) return;
  on = now;
  modes.dataset.at = String(now);
  kinds.forEach((a, i) => {
    if (i === now) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
  });
  for (const list of [words, shots])
    for (const [i, el] of list.entries()) el.toggleAttribute("data-on", i === now);
}

let asked = false;
function moved() {
  if (asked) return;
  asked = true;
  requestAnimationFrame(() => {
    asked = false;
    turn();
    sky.show(view());
  });
}
addEventListener("scroll", moved, { passive: true });
addEventListener("resize", moved);
addEventListener("load", moved);
still.addEventListener("change", moved);

/* The water answers a finger or a pointer. */
addEventListener("pointermove", (e) => sky.touch(e.clientX, e.clientY, 0.55), { passive: true });
addEventListener("pointerdown", (e) => sky.touch(e.clientX, e.clientY, 1), { passive: true });

/* The notebooks: the shelf, then a page, once they come into view. */
const notes = one<HTMLElement>(".notes-shots");
new IntersectionObserver(
  ([entry], watch) => {
    if (!entry?.isIntersecting) return;
    watch.disconnect();
    setTimeout(() => notes.toggleAttribute("data-on", true), still.matches ? 0 : 1200);
  },
  { threshold: 0.55 },
).observe(notes);

/* You Time: shown once when it comes into view, then it is theirs to turn. */
const swap = one<HTMLElement>(".swap");
const button = one<HTMLButtonElement>(".act.turn");
let turned = false;
function rest(off: boolean) {
  swap.toggleAttribute("data-on", off);
  button.setAttribute("aria-pressed", String(off));
  one<HTMLElement>(".act.turn span").textContent = off ? "Back to work" : "You Time";
}
button.addEventListener("click", () => {
  turned = true;
  rest(!swap.hasAttribute("data-on"));
});
new IntersectionObserver(
  ([entry], watch) => {
    if (!entry?.isIntersecting) return;
    watch.disconnect();
    setTimeout(() => turned || rest(true), 1100);
  },
  { threshold: 0.6 },
).observe(swap);

for (const input of many<HTMLInputElement>('input[name="weather"]')) {
  input.addEventListener("change", () => {
    weather = input.value as Weather;
    moved();
  });
}
