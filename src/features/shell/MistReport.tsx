/**
 * What Mist stopped, under the shield: thirty days as a bank of mist, then who it was, on this
 * page or in all those days. The numbers never leave this computer.
 */
import { createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import type { PageShield, MistReport as Report, Tracker } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { Button, IconButton, Segmented } from "../../ui";
import { openSettings } from "../settings/state";
import "./mist.css";
import { busiest, dayWords, drawn, headline, many, ownerOf, ridge, spots } from "./mist";

const WIDTH = 380;
const HEIGHT = 74;
/** The first and the last day stand over the words below them. */
const SIDES = 20;
/** A list starts with this many, and the rest come when they are asked for. */
const FEW = 5;

function Bank(props: { report: Report }) {
  const id = createUniqueId();
  const [over, setOver] = createSignal<number | null>(null);
  const days = () => drawn(props.report.days);
  const today = () => days().at(-1)?.day ?? "";
  const points = () => spots(days(), WIDTH, HEIGHT, SIDES);
  // On to both edges at the height it has there.
  const line = () => {
    const [first, last] = [points()[0], points().at(-1)];
    if (!first || !last) return "";
    return `M0 ${first.y}L${ridge(points()).slice(1)}L${WIDTH} ${last.y}`;
  };
  const ground = () => `${line()}V${HEIGHT + 30}H0Z`;
  /** The day under the pointer, or else the busiest one. */
  const told = () => over() ?? busiest(days());
  const says = (i: number) => {
    const d = days()[i];
    return d
      ? `${many(d.stopped)} ${d.day === today() ? "today" : `on ${dayWords(d.day, "")}`}`
      : "";
  };
  const find = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    const box = e.currentTarget.getBoundingClientRect();
    const last = days().length - 1;
    const part = (((e.clientX - box.left) / box.width) * WIDTH - SIDES) / (WIDTH - 2 * SIDES);
    setOver(Math.max(0, Math.min(last, Math.round(part * last))));
  };
  const step = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const last = days().length - 1;
    setOver(Math.max(0, Math.min(last, (told() ?? last) + by)));
  };
  return (
    <div class="mi-bank">
      <div
        class="mi-plot"
        role="slider"
        tabIndex={0}
        aria-label="Stopped each day"
        aria-valuemin={0}
        aria-valuemax={days().length - 1}
        aria-valuenow={told() ?? days().length - 1}
        aria-valuetext={says(told() ?? days().length - 1)}
        onPointerMove={find}
        onPointerLeave={() => setOver(null)}
        onKeyDown={step}
        onBlur={() => setOver(null)}
      >
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT + 30}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop class="mi-crest" offset="0" />
              <stop class="mi-foot" offset="1" />
            </linearGradient>
          </defs>
          <path class="mi-haze" d={ground()} />
          <path d={ground()} fill={`url(#${id})`} />
          <path class="mi-line" d={line()} />
        </svg>
        <Show when={told() !== null && points()[told() ?? 0]}>
          {(spot) => (
            <div
              class="mi-day"
              data-end={spot().x > WIDTH * 0.7 ? "" : undefined}
              style={{
                left: `${(spot().x / WIDTH) * 100}%`,
                "--rise": `${(spot().y / (HEIGHT + 30)) * 100}%`,
              }}
            >
              <span>{says(told() ?? 0)}</span>
              <i />
            </div>
          )}
        </Show>
      </div>
      <div class="mi-span" aria-hidden="true">
        <span>{dayWords(days()[0]?.day ?? "", "")}</span>
        <span>Today</span>
      </div>
    </div>
  );
}

function Trackers(props: { all: readonly Tracker[]; own: string }) {
  const [every, setEvery] = createSignal(false);
  const most = () => Math.max(1, ...props.all.map((t) => t.stopped));
  const shown = () => (every() ? props.all : props.all.slice(0, FEW));
  return (
    <>
      <ol class="mi-list">
        <For each={shown()}>
          {(t) => (
            <li style={{ "--part": t.stopped / most() }}>
              <span class="mi-name" data-own={t.name ? undefined : ""} title={t.name || undefined}>
                {t.name || props.own}
              </span>
              <Show when={ownerOf(t.name)}>
                {(owner) => <span class="mi-owner">{owner()}</span>}
              </Show>
              <span class="mi-count">{many(t.stopped)}</span>
            </li>
          )}
        </For>
      </ol>
      <Show when={!every() && props.all.length > FEW}>
        <Button kind="quiet" data-size="small" class="mi-more" onClick={() => setEvery(true)}>
          {`Show ${props.all.length - FEW} more`}
        </Button>
      </Show>
    </>
  );
}

export function MistReport(props: {
  tabId: string;
  origin: string;
  page: PageShield | null;
  onSite: (on: boolean) => void;
  onClose: () => void;
}) {
  const site = () => props.origin.replace(/^https?:\/\/(www\.)?/, "");
  const siteOn = () => props.page?.siteOn !== false;
  const [report, setReport] = createSignal<Report | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [chosen, setChosen] = createSignal<"page" | "days" | null>(null);
  const side = () => chosen() ?? ((report()?.pageStopped ?? 0) > 0 ? "page" : "days");

  const load = () =>
    void call("shield_report", { tabId: props.tabId })
      .then((next) => {
        setReport(next);
        setFailed(false);
      })
      .catch(() => setFailed(!report()));
  onMount(load);
  // A page that is still arriving goes on adding to it.
  const again = setInterval(() => {
    if (report() && props.page && props.page.blocked !== report()?.pageStopped) load();
  }, 500);
  onCleanup(() => clearInterval(again));

  return (
    <div class="mi">
      <header class="mi-top">
        <h2>Mist</h2>
        <IconButton
          icon="settings"
          size={14}
          label="Mist settings"
          onClick={() => {
            props.onClose();
            openSettings("privacy");
          }}
        />
      </header>
      <Show when={failed()}>
        <p class="mi-empty" role="alert">
          Couldn't read the report. Mist is still working.
        </p>
      </Show>
      <Show when={report()}>
        {(now) => (
          <>
            <p class="mi-said">{headline(now().days, now().stopped)}</p>
            <Bank report={now()} />
            <div class="mi-who">
              <Segmented
                label="Show"
                look="text"
                value={side()}
                options={[
                  { value: "page", label: "This page" },
                  { value: "days", label: "30 days" },
                ]}
                onChange={setChosen}
              />
              <span>
                {side() === "page"
                  ? `${many(now().pageStopped)} stopped`
                  : now().trackers === 1
                    ? "1 tracker"
                    : `${many(now().trackers)} trackers`}
              </span>
            </div>
            <div class="mi-scroll">
              <Show
                when={side() === "page"}
                fallback={
                  <Show
                    when={now().most.length > 0}
                    fallback={<p class="mi-empty">No trackers yet.</p>}
                  >
                    <Trackers all={now().most} own="Ads from sites themselves" />
                  </Show>
                }
              >
                <Show
                  when={now().page.length > 0}
                  fallback={
                    <p class="mi-empty">
                      {siteOn()
                        ? "Nothing needed stopping on this page."
                        : "Mist is off here, so this page loads its ads and trackers."}
                    </p>
                  }
                >
                  <Trackers all={now().page} own="This site itself" />
                </Show>
              </Show>
            </div>
          </>
        )}
      </Show>
      <Show when={props.origin}>
        <label class="mi-site">
          <span>
            <span class="mi-host" title={site()}>
              Mist on {site()}
            </span>
            <small>Turn it off if part of the page is missing.</small>
          </span>
          <input
            class="ui-switch"
            type="checkbox"
            role="switch"
            checked={siteOn()}
            aria-checked={siteOn()}
            onChange={(e) => props.onSite(e.currentTarget.checked)}
          />
        </label>
      </Show>
    </div>
  );
}
