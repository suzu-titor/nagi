/**
 * The first minute with Nagi. A day passes over it: each step moves the sun on, and the last
 * one has the sky that is outside now. Five short steps, each skippable, "Skip all" always there.
 */
import { createSignal, type JSX, Match, onMount, Show, Switch } from "solid-js";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { after, Button, play, reducedMotion } from "../../ui";
import { managerName } from "../passwords/manager";
import { connectedProviders, ProvidersList } from "../providers";
import { Wordmark } from "../shell/Brand";
import { FullscreenNotice } from "../shell/CaptionButtons";
import { attempt, createSample, openSample, pickFolder } from "../shell/data";
import { hello } from "../shell/sites";
import type { ShellActions } from "../shell/types";
import { Sky, underSky, useSky, wearSky } from "../sky";
import { look, shownTheme, solidly } from "../themes/appearance";
import { themeVars } from "../themes/vars";
import { createBring } from "./bring";
import { STEPS, type Step, SUNS, sayBrought } from "./model";
import { BringAllSheet, LookSheet, ModesSheet } from "./Sheets";
import { endWelcome } from "./state";
import { WelcomeDemo } from "./WelcomeDemo";
import "../themes/themes.css";
import "./welcome.css";

/** Between one part coming in and the next, in milliseconds. */
const BEAT = 70;

export function Welcome(props: { actions: Pick<ShellActions, "openWorkspace" | "newTab"> }) {
  const [step, setStep] = createSignal<Step>("hello");
  /** The sky is ahead of the words, which wait for the old ones to go. */
  const [hour, setHour] = createSignal<Step>("hello");
  const [busy, setBusy] = createSignal(false);
  const bring = createBring();
  const live = useSky(
    () => true,
    true,
    () => SUNS[hour()],
  );
  wearSky(live);

  let screen!: HTMLElement;
  let words!: HTMLDivElement;
  let sheet: HTMLDivElement | undefined;
  let foot!: HTMLDivElement;
  let title!: HTMLHeadingElement;

  /** Words, then the paper, then what is on it. One movement, from the lower left up. */
  const arrive = (from = 0) => {
    if (reducedMotion()) return;
    const rise = (el: Element, at: number, far: number) =>
      play(
        el,
        [
          { opacity: 0, translate: `0 ${far}px` },
          { opacity: 1, translate: "0 0" },
        ],
        "--t-dawn",
        { delay: from + at * BEAT, fill: "backwards" },
      );
    [...words.children, foot].forEach((el, i) => {
      rise(el, i, 14);
    });
    if (!sheet) return;
    rise(sheet, 1, 36);
  };

  let turning = false;
  const go = (to: Step) => {
    if (turning || to === step()) return;
    setHour(to);
    const show = () => {
      turning = false;
      setStep(to);
      screen.scrollTop = 0;
      title.focus({ preventScroll: true });
      arrive();
    };
    const parts = [words, foot, sheet].filter((el) => el !== undefined);
    const gone = parts.map((el) =>
      play(el, [{ opacity: 1 }, { opacity: 0, translate: "0 -8px" }], "--t-side-out", {
        fill: "forwards",
      }),
    );
    const last = gone[0];
    if (!last) return show();
    turning = true;
    after(last, () => {
      show();
      for (const animation of gone) animation?.cancel();
    });
  };
  const next = () => go(STEPS[STEPS.indexOf(step()) + 1] ?? "done");
  const back = () => go(STEPS[STEPS.indexOf(step()) - 1] ?? "hello");

  const enter = async (get: () => Promise<Workspace | undefined>, isSample = false) => {
    if (busy()) return;
    setBusy(true);
    if (isSample) {
      await openSample(props.actions, endWelcome);
    } else {
      await attempt("Couldn't open that", async () => {
        const target = await get();
        if (!target) return;
        await endWelcome();
        await props.actions.openWorkspace(target);
      });
    }
    setBusy(false);
  };

  onMount(() => arrive(reducedMotion() ? 0 : 250));

  const quiet = () => {
    const [box, from] = [words.getBoundingClientRect(), screen.getBoundingClientRect()];
    return [
      box.left - from.left,
      box.top - from.top,
      box.right - from.left,
      box.bottom - from.top,
    ] as const;
  };
  const Back = () => (
    <Button kind="quiet" onClick={back}>
      Back
    </Button>
  );
  const page = (of: { title: string; text: JSX.Element }) => (
    <>
      <h1 ref={title} tabindex={-1}>
        {of.title}
      </h1>
      <p>{of.text}</p>
    </>
  );

  const stepIndex = () => STEPS.indexOf(step()) + 1;
  /**
   * Step 5 previews the user's chosen light or dark themes, so its paper wears that theme
   * rather than the night sky's dark override.
   */
  const sheetStyle = (): Record<string, string> | undefined => {
    if ((step() !== "done" && hour() !== "done") || !live.vars()) return undefined;
    const theme = shownTheme();
    return {
      ...Object.fromEntries(
        Object.entries(themeVars(theme, look(), solidly())).map(([name, value]) => [
          `--${name}`,
          value,
        ]),
      ),
      "--wl-ink": theme.colors.ink,
      "color-scheme": theme.base,
    };
  };

  return (
    <main
      ref={screen}
      class="gr wl"
      data-first=""
      data-step={step()}
      data-sky={live.paint().tone}
      style={{ ...underSky(live), "--wl-ink": live.worn().colors.ink }}
    >
      <div class="gr-drag" aria-hidden="true" />
      <FullscreenNotice floating />
      <div class="gr-sky">
        <Sky live={live} words={quiet} />
      </div>
      <div class="wl-page">
        <header class="gr-top wl-top">
          <Wordmark height={34} />
          <div class="wl-top-end">
            <span class="wl-step-count">
              <span class="ui-hidden">Step </span>
              {stepIndex()} of {STEPS.length}
            </span>
            <Show when={step() !== "done"}>
              <Button kind="quiet" disabled={busy()} onClick={() => void endWelcome()}>
                Skip all
              </Button>
            </Show>
          </div>
        </header>

        <div ref={words} class="wl-words">
          <Switch>
            <Match when={step() === "hello"}>
              {page({
                title: "Ask, research and build in one place",
                text: (
                  <>
                    Ask about the page you are reading, let Nagi research a question into a
                    notebook, or have something built beside its preview.
                    <span class="wl-name-line">
                      Nagi is the calm that comes when the wind drops at sea.
                    </span>
                  </>
                ),
              })}
            </Match>
            <Match when={step() === "providers"}>
              {page({
                title: "Connect an assistant",
                text: "Use the subscriptions you already have. Connect one or several, or skip this and use Nagi as a browser.",
              })}
            </Match>
            <Match when={step() === "bring"}>
              {page({
                title: "Bring things along",
                text: (
                  <span aria-live="polite">
                    {bring.problem() ??
                      (bring.brought()
                        ? sayBrought(
                            bring.brought() as NonNullable<ReturnType<typeof bring.brought>>,
                          )
                        : "Everything here is optional. Nagi copies from this computer and never sends your data anywhere.")}
                  </span>
                ),
              })}
            </Match>
            <Match when={step() === "modes"}>
              {page({
                title: "Your modes",
                text: "A mode keeps its own projects, tabs, notebooks and conversations separate, so Study, Work and everyday browsing stay tidy. You stay signed in to the same sites in every mode.",
              })}
            </Match>
            <Match when={step() === "done"}>
              {page({
                title: hello(new Date().getHours()),
                text: (
                  <>
                    You are ready. Open the harbour sample project to see a live page, a finished
                    research notebook and a question to try, or start browsing right away.
                    <Show when={managerName()}>
                      {(name) => <> {name()} asks you to sign in when your first page opens.</>}
                    </Show>
                  </>
                ),
              })}
            </Match>
          </Switch>
        </div>

        <div ref={(el) => (sheet = el)} class="wl-sheet" style={sheetStyle()}>
          <div class="wl-sheet-scroll">
            <Switch>
              <Match when={step() === "hello"}>
                <WelcomeDemo />
              </Match>
              <Match when={step() === "providers"}>
                <ProvidersList compact />
              </Match>
              <Match when={step() === "bring"}>
                <BringAllSheet bring={bring} />
              </Match>
              <Match when={step() === "modes"}>
                <ModesSheet />
              </Match>
              <Match when={step() === "done"}>
                <LookSheet />
              </Match>
            </Switch>
          </div>
        </div>

        <div ref={foot} class="gr-buttons wl-buttons">
          <Switch
            fallback={
              <>
                <Button kind="primary" onClick={next}>
                  Continue
                </Button>
                <Back />
              </>
            }
          >
            <Match when={step() === "hello"}>
              <Button kind="primary" onClick={next}>
                Begin
              </Button>
              <Button disabled={busy()} onClick={() => void enter(createSample, true)}>
                Try the sample project
              </Button>
            </Match>
            <Match when={step() === "providers"}>
              <Button kind="primary" onClick={next}>
                {connectedProviders().length > 0 ? "Continue" : "Skip for now"}
              </Button>
              <Back />
            </Match>
            <Match when={step() === "bring" && !bring.brought() && bring.sources()?.length}>
              <Button
                kind="primary"
                disabled={!bring.ready() || bring.busy()}
                onClick={() => void bring.take()}
              >
                {bring.busy() ? "Bringing it over…" : "Bring browser data"}
              </Button>
              <Button kind="quiet" disabled={bring.busy()} onClick={next}>
                Not now
              </Button>
              <Back />
            </Match>
            <Match when={step() === "modes"}>
              <Button kind="primary" onClick={next}>
                Continue
              </Button>
              <Back />
            </Match>
            <Match when={step() === "done"}>
              <Button
                kind="primary"
                disabled={busy()}
                onClick={() => void enter(createSample, true)}
              >
                Try the sample project
              </Button>
              <Button
                disabled={busy()}
                onClick={() => void enter(() => call("workspace_browsing"))}
              >
                Start browsing
              </Button>
              <Button kind="quiet" disabled={busy()} onClick={() => void enter(pickFolder)}>
                Open a folder
              </Button>
              <Back />
            </Match>
          </Switch>
        </div>
      </div>
    </main>
  );
}
