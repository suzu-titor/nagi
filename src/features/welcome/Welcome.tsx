/**
 * The first minute with Nagi. A day passes over it: each step moves the sun on, and the last
 * one has the sky that is outside now. The words lie on the sky and the choices on paper.
 */
import { createSignal, type JSX, Match, onMount, Show, Switch } from "solid-js";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { after, Button, play, reducedMotion } from "../../ui";
import { managerName } from "../passwords/manager";
import { Wordmark } from "../shell/Brand";
import { FullscreenNotice } from "../shell/CaptionButtons";
import { attempt, pickFolder } from "../shell/data";
import { hello } from "../shell/sites";
import type { ShellActions } from "../shell/types";
import { Sky, underSky, useSky, wearSky } from "../sky";
import { createBring } from "./bring";
import { STEPS, type Step, SUNS, sayBrought } from "./model";
import { BringSheet, LookSheet, PasswordsSheet, RestSheet } from "./Sheets";
import { endWelcome } from "./state";
import "../themes/themes.css";
import "./welcome.css";

/** Between one part coming in and the next, in milliseconds. */
const BEAT = 70;

export function Welcome(props: { actions: Pick<ShellActions, "openWorkspace"> }) {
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
    sheet
      .querySelectorAll(":scope li, :scope .st-row, :scope > :not(ul, .wl-rows)")
      .forEach((el, i) => {
        rise(el, 3 + i * 0.6, 10);
      });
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
  const skipPasswords = (step: Step) => step === "passwords" && !isWindows();
  const next = () => {
    let i = STEPS.indexOf(step()) + 1;
    while (skipPasswords(STEPS[i] ?? "done")) i += 1;
    go(STEPS[i] ?? "done");
  };
  const back = () => {
    let i = STEPS.indexOf(step()) - 1;
    while (i >= 0 && skipPasswords(STEPS[i] ?? "hello")) i -= 1;
    go(STEPS[i] ?? "hello");
  };

  const enter = async (get: () => Promise<Workspace | undefined>) => {
    if (busy()) return;
    setBusy(true);
    await attempt("Couldn't open that", async () => {
      const target = await get();
      if (!target) return;
      await endWelcome();
      await props.actions.openWorkspace(target);
    });
    setBusy(false);
  };

  onMount(() => arrive(reducedMotion() ? 0 : 350));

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
        <header class="gr-top">
          <Wordmark height={34} />
        </header>
        <div ref={words} class="wl-words">
          <Switch>
            <Match when={step() === "hello"}>
              {page({
                title: "Welcome to Nagi",
                text: "Nagi is the calm that comes when the wind drops at sea. Make it yours in about a minute, and change any of it later.",
              })}
            </Match>
            <Match when={step() === "bring"}>
              {page({
                title: "Bring your things over",
                text: (
                  <span aria-live="polite">
                    {bring.problem() ??
                      (bring.brought()
                        ? sayBrought(
                            bring.brought() as NonNullable<ReturnType<typeof bring.brought>>,
                          )
                        : bring.sources()?.length === 0
                          ? "Any browser can save its bookmarks to a file for you."
                          : "Nagi copies them from your other browser, which keeps its own. Nothing leaves this computer.")}
                  </span>
                ),
              })}
            </Match>
            <Match when={step() === "passwords"}>
              {page({
                title: "Where do your passwords live?",
                text: "Use the manager you have, or let Nagi keep them. Those in your old browser stay there.",
              })}
            </Match>
            <Match when={step() === "look"}>
              {page({
                title: "Pick a look you like",
                text: "The window changes as you choose. You can make a theme of your own later, in Settings.",
              })}
            </Match>
            <Match when={step() === "rest"}>
              {page({ title: "A few last things", text: "These are fine as they are, too." })}
            </Match>
            <Match when={step() === "done"}>
              {page({
                title: hello(new Date().getHours()),
                text: (
                  <>
                    That's everything. From here on the sky keeps your hours, and this is the one
                    you have now.
                    <Show when={managerName()}>
                      {(name) => <> {name()} asks you to sign in when your first page opens.</>}
                    </Show>
                  </>
                ),
              })}
            </Match>
          </Switch>
        </div>
        <Show when={step() !== "hello" && step() !== "done"}>
          <div ref={(el) => (sheet = el)} class="wl-sheet">
            <Switch>
              <Match when={step() === "bring"}>
                <BringSheet bring={bring} />
              </Match>
              <Match when={step() === "passwords"}>
                <PasswordsSheet />
              </Match>
              <Match when={step() === "look"}>
                <LookSheet />
              </Match>
              <Match when={step() === "rest"}>
                <RestSheet />
              </Match>
            </Switch>
          </div>
        </Show>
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
              <Button kind="quiet" onClick={() => void endWelcome()}>
                Skip setup
              </Button>
            </Match>
            <Match when={step() === "bring" && !bring.brought() && bring.sources()?.length}>
              <Button
                kind="primary"
                disabled={!bring.ready() || bring.busy()}
                onClick={() => void bring.take()}
              >
                {bring.busy() ? "Bringing them over…" : "Bring them over"}
              </Button>
              <Button kind="quiet" disabled={bring.busy()} onClick={next}>
                Not now
              </Button>
              <Back />
            </Match>
            <Match when={step() === "done"}>
              <Button
                kind="primary"
                disabled={busy()}
                onClick={() => void enter(() => call("workspace_browsing"))}
              >
                Start browsing
              </Button>
              <Button disabled={busy()} onClick={() => void enter(pickFolder)}>
                Open a project folder
              </Button>
              <Back />
            </Match>
          </Switch>
        </div>
      </div>
    </main>
  );
}
