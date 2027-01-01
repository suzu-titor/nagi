/** The painted sky. It draws once and rests; only what falls or drifts is drawn again. */
import { createEffect, createMemo, on, onCleanup, onMount, Show } from "solid-js";
import { call } from "../../lib/ipc";
import { reducedMotion } from "../../ui";
import { look, painted } from "../themes/appearance";
import { colour, painting, stillInk, thickness } from "./clouds";
import { createFalling, type Falling } from "./falling";
import { Ground } from "./Ground";
import { drawMoon, drawStars, moonWay } from "./heavens";
import type { LiveSky } from "./live";
import { gradient, type SkyPaint } from "./palette";
import "./sky.css";

/** Thirty a second is enough for rain, and half the work of sixty. */
const FRAME = 33;
/** Clouds are slow enough for five. */
const DRIFT = 200;
/** How often to ask whether the window can be seen at all, while something moves. */
const ASK = 1000;
/** One still moment, for those who want no movement. */
const STILL = 41.7;
const MOON = 58;
/** Clouds that come later than this many milliseconds come up softly. */
const LATE = 40;
/** Between two flashes, in seconds. Never closer than the first. */
const FLASH = { least: 14, more: 36 };

/** Whether two paints are so near that the step between them cannot be seen. */
function near(a: SkyPaint, b: SkyPaint): boolean {
  const all = (p: SkyPaint) => [...p.sky, ...p.bank, ...p.deck, p.page];
  const theirs = all(b);
  return all(a).every((c, i) => {
    const [x, y] = [
      Number.parseInt(c.slice(1), 16),
      Number.parseInt((theirs[i] as string).slice(1), 16),
    ];
    return [16, 8, 0].every((s) => Math.abs(((x >> s) & 255) - ((y >> s) & 255)) < 6);
  });
}

export function Sky(props: {
  live: LiveSky;
  /** The part of the sky that words lie on, in its own pixels. */
  words?: () => readonly [number, number, number, number];
  /** Words can be anywhere, so nothing bright may be. */
  hushed?: boolean;
}) {
  let root!: HTMLDivElement;
  let wash!: HTMLDivElement;
  let stars!: HTMLCanvasElement;
  let moon!: HTMLCanvasElement;
  let bank!: HTMLCanvasElement;
  let deck!: HTMLCanvasElement;
  let fall!: HTMLCanvasElement;
  let flash!: HTMLDivElement;
  const scene = () => props.live.scene();
  const paint = () => props.live.paint();

  let falling: Falling | null | undefined;
  let size: [number, number] = [0, 0];
  let seen = true;
  /** Other windows lie over all of Nagi, or it is minimized. The page is not told of either. */
  let covered = false;
  let asking: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  /** Seconds the sky has been moving, so it goes on from where it stopped. */
  let clock = STILL;
  let last = 0;
  let nextFlash = 0;

  /** What is there now stays on top for a moment and fades. */
  const dissolve = (canvas: HTMLCanvasElement) => {
    if (!canvas.width || typeof canvas.animate !== "function" || !seen || reducedMotion()) return;
    const old = canvas.cloneNode() as HTMLCanvasElement;
    stillInk(old)?.drawImage(canvas, 0, 0);
    canvas.after(old);
    const opacity = getComputedStyle(canvas).opacity;
    const out = old.animate([{ opacity }, { opacity: 0 }], {
      duration: 1600,
      easing: "ease-in-out",
    });
    out.onfinish = () => old.remove();
    out.oncancel = () => old.remove();
  };

  /** Clouds that were not there when the sky was come up out of it. */
  const arise = (canvas: HTMLCanvasElement) => {
    if (reducedMotion() || typeof canvas.animate !== "function") return;
    canvas.animate([{ opacity: 0 }, { opacity: getComputedStyle(canvas).opacity }], {
      duration: 700,
      easing: "ease-out",
    });
  };

  const clouds = createMemo(() => {
    const p = paint();
    return { bank: props.hushed ? p.deck : p.bank, deck: p.deck, cover: scene().cover };
  });
  let before: SkyPaint | undefined;
  createEffect(
    on(clouds, ({ bank: high, deck: wide, cover }) => {
      const now = paint();
      const first = before === undefined;
      const jump = before !== undefined && !near(before, now);
      before = now;
      if (jump && !reducedMotion()) {
        const old = wash.cloneNode() as HTMLDivElement;
        old.style.background = wash.style.background;
        wash.after(old);
        const out = old.animate?.([{ opacity: 1 }, { opacity: 0 }], {
          duration: 1600,
          easing: "ease-in-out",
        });
        if (out) out.onfinish = () => old.remove();
        else old.remove();
      }
      wash.style.background = gradient(now);
      let stale = false;
      onCleanup(() => {
        stale = true;
      });
      const asked = performance.now();
      const draw = async () => {
        const [near, far] = await Promise.all([painting("bank"), painting("deck")]);
        if (stale) return;
        if (jump) for (const c of [bank, deck]) dissolve(c);
        const late = first && performance.now() - asked > LATE;
        colour(bank, near, high);
        if (cover > 0) colour(deck, far, wide, thickness(cover), 2);
        else deck.width = 0;
        if (late) for (const c of [bank, deck]) arise(c);
      };
      // Without the pictures there is still a sky.
      void draw().catch(() => {});
    }),
  );

  const drawHeavens = () => {
    const [width, height] = size;
    if (!width) return;
    if (paint().stars > 0) drawStars(stars, width, height);
    if (paint().moon > 0) drawMoon(moon, MOON, scene().moon, scene().south);
  };

  const moves = () => look() && painted() >= 0 && !reducedMotion();
  /** Milliseconds until the next picture, or none when nothing moves. */
  const pace = () => {
    if (!moves()) return null;
    if (scene().falls && falling?.cheap) return FRAME;
    return scene().cover > 0 ? DRIFT : null;
  };

  const show = () => {
    const now = scene();
    if (now.cover > 0) {
      // Once around in the time the wind takes, never fast enough to notice.
      const width = deck.clientWidth / 2;
      const speed = 1.2 + now.wind * 0.5;
      if (width) deck.style.translate = `${-(width - ((clock * speed) % width)).toFixed(2)}px`;
    }
    if (!falling) return;
    if (!now.falls) return falling.clear();
    const { color, alpha } = paint().falling;
    falling.draw(
      {
        ...{ kind: now.falls, amount: now.amount, wind: now.wind, color, alpha },
        hush: paint().tone === "dark" ? 0.4 : now.falls === "snow" ? 1 : 0.6,
      },
      clock,
    );
  };

  const lightning = () => {
    if (scene().kind !== "thunder" || props.live.festive()) return;
    if (!nextFlash) nextFlash = clock + FLASH.least + Math.random() * FLASH.more;
    if (clock < nextFlash) return;
    nextFlash = clock + FLASH.least + Math.random() * FLASH.more;
    flash.style.setProperty("--at", `${58 + Math.random() * 34}%`);
    flash.animate?.(
      [
        { opacity: 0 },
        { opacity: 0.85, offset: 0.12, easing: "ease-out" },
        { opacity: 0.5, offset: 0.3 },
        { opacity: 0 },
      ],
      { duration: 1500, easing: "ease-in-out" },
    );
  };

  const stop = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = undefined;
    last = 0;
  };
  const rest = () => {
    stop();
    clearInterval(asking);
    asking = undefined;
    covered = false;
  };
  const ask = () =>
    void call("frame_seen").then(
      (now) => {
        if (!asking || covered === !now) return;
        covered = !now;
        if (covered) stop();
        else start();
      },
      () => {},
    );
  const step = (now: number) => {
    // The wait can end a frame early, which would draw more often than is of use.
    const due = pace();
    if (last && due !== null && now - last < due - 5) {
      frame = requestAnimationFrame(step);
      return;
    }
    // A pause does not make the rain jump.
    if (last) clock += Math.min(0.25, (now - last) / 1000);
    last = now;
    show();
    lightning();
    if (due === null) return rest();
    timer = setTimeout(() => {
      frame = requestAnimationFrame(step);
    }, due - 12);
  };
  const start = () => {
    stop();
    if (!seen || document.hidden || !size[0]) return rest();
    if (scene().falls && falling === undefined) {
      falling = createFalling(fall);
      measure();
    }
    if (pace() === null) {
      rest();
      clock = moves() ? clock : STILL;
      show();
      return;
    }
    asking ??= setInterval(ask, ASK);
    if (!covered) frame = requestAnimationFrame(step);
  };

  const measure = () => {
    size = [root.clientWidth, root.clientHeight];
    falling?.size(...size, props.words?.() ?? [0, 0, ...size]);
  };

  onMount(() => {
    const resized = new ResizeObserver(() => {
      const [width, height] = size;
      measure();
      if (size[0] !== width || size[1] !== height) drawHeavens();
      start();
    });
    resized.observe(root);
    // Scrolled out of sight is as good as hidden.
    const inView = new IntersectionObserver(([entry]) => {
      seen = entry?.isIntersecting ?? true;
      start();
    });
    inView.observe(root);
    document.addEventListener("visibilitychange", start);
    window.addEventListener("focus", ask);
    onCleanup(() => {
      rest();
      window.removeEventListener("focus", ask);
      resized.disconnect();
      inView.disconnect();
      document.removeEventListener("visibilitychange", start);
      falling?.end();
    });
  });
  createEffect(
    on(
      () => [paint().stars > 0, paint().moon > 0, scene().moon.phase.toFixed(2), scene().south],
      drawHeavens,
    ),
  );
  createEffect(on([scene, paint, moves], () => queueMicrotask(start)));

  const way = () => moonWay(Date.now() + 0 * scene().sun.altitude);
  return (
    <div
      ref={root}
      class="sky"
      aria-hidden="true"
      data-tone={paint().tone}
      data-kind={scene().kind}
      data-hushed={props.hushed ? "" : undefined}
      style={{
        "--sky-glow": paint().glow.color,
        "--sky-glow-on": paint().glow.alpha,
        "--sky-page": paint().page,
        "--sky-moon-x": `${56 + way() * 30}%`,
        "--sky-moon-y": `${30 - Math.sin(way() * Math.PI) * 17}%`,
      }}
    >
      <div ref={wash} class="sky-wash" />
      <canvas ref={stars} class="sky-stars" style={{ opacity: paint().stars }} />
      <div class="sky-moon" style={{ opacity: paint().moon }}>
        <canvas ref={moon} width={0} height={0} />
      </div>
      <div class="sky-glow" />
      <div class="sky-over">
        <canvas ref={deck} class="sky-deck" width={0} height={0} />
      </div>
      <div ref={flash} class="sky-flash" />
      <canvas ref={bank} class="sky-bank" width={0} height={0} />
      <canvas ref={fall} class="sky-fall" width={0} height={0} />
      <div class="sky-grain" />
      <Show when={props.live.festive() && !props.hushed}>
        <Ground lit={scene().sun.altitude < 3} dark={paint().tone === "dark"} />
      </Show>
    </div>
  );
}
