import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { AppError, call } from "../../lib/ipc";
import { Icon, showToast } from "../../ui";
import { PERMISSIONS } from "./permission";
import { offerFor, type SlashCommand, type Typed, typedCommand, without } from "./slash";
import {
  activeRun,
  canUse,
  choose,
  chosenEffort,
  chosenModel,
  chosenProvider,
  conversation,
  draft,
  effortsOf,
  focusComposer,
  fullName,
  helperLimits,
  helpersAtOnce,
  limitHelpers,
  newThread,
  patchDraft,
  permission,
  providers,
  runs,
  setNotice,
  setPermission,
  threadId,
  undecidedRun,
} from "./state";
import { EFFORT } from "./words";

const PLAN = "Make a plan for this first, and don't change any files yet: ";

const tell = (e: unknown) =>
  setNotice(e instanceof AppError ? e.message : "That didn't work. Try again.");

const mark = (how: "settle" | "archive", said: string) => () => {
  const id = threadId();
  if (!id) return;
  void call("thread_mark", { threadId: id, mark: how })
    .then(() => showToast(said))
    .catch(tell);
};

/** Only what can be done right now, so nothing here ever answers "not possible". */
function commandsNow(): SlashCommand[] {
  const using = chosenProvider();
  const building = draft().mode === "build";
  const efforts = effortsOf(using, chosenModel());
  const answering = activeRun();
  const quiet = runs().length > 0 && !answering && !undecidedRun();
  const list: (SlashCommand | false | undefined)[] = [
    building && {
      name: "ask",
      note: "Ask a question, without any changes",
      run: () => patchDraft({ mode: "ask" }),
    },
    !building && {
      name: "build",
      note: "Describe a change to the project",
      run: () => patchDraft({ mode: "build" }),
    },
    {
      name: "plan",
      note: "Ask for a plan before any change",
      run: () => patchDraft({ mode: "build", text: PLAN + draft().text }),
    },
    !building && {
      name: "research",
      note: "Look something up on the web and write it up",
      run: () => patchDraft({ text: `Start a research on ${draft().text.trim() || "this"}` }),
    },
    {
      name: "model",
      note: "Choose who answers",
      choices: () =>
        (providers() ?? [])
          .filter((p) => canUse(p, draft().mode))
          .flatMap((p) =>
            [null, ...p.models.map((m) => m.id)].map((model) => ({
              word: `${p.name} ${model ?? "default"}`,
              label: model ? fullName(p, model) : `${p.name}, its own default`,
              checked: using?.id === p.id && chosenModel() === model,
              run: () => choose({ provider: p.id, model }),
            })),
          ),
    },
    efforts.length > 0 && {
      name: "effort",
      note: "Choose how long it thinks",
      choices: () =>
        [null, ...efforts].map((effort) => ({
          word: effort ?? "default",
          label: EFFORT(effort),
          checked: chosenEffort() === effort,
          run: () => choose({ effort }),
        })),
    },
    building &&
      !using?.helpersReason && {
        name: "delegate",
        note: "Choose how many helpers may work at once",
        choices: () => [
          {
            word: "off",
            label: "No helpers",
            checked: !draft().helpers,
            run: () => patchDraft({ helpers: false }),
          },
          ...helperLimits().map((n) => ({
            word: Number.isFinite(n) ? String(n) : "all",
            label:
              n === 1
                ? "One helper at a time"
                : Number.isFinite(n)
                  ? `Up to ${n} helpers at once`
                  : "As many helpers as it needs",
            checked: draft().helpers && helpersAtOnce() === n,
            run: () => limitHelpers(n),
          })),
        ],
      },
    building &&
      using?.id !== "codex" && {
        name: "permissions",
        note: "Choose what it may do without asking",
        choices: () =>
          PERMISSIONS.map(({ value, label }) => ({
            word: { all: "everything", edits: "commands", auto: "autopilot" }[value],
            label,
            checked: permission() === value,
            run: () => void setPermission(value),
          })),
      },
    {
      name: "new",
      note: "Start a new conversation",
      run: () => void newThread().then(focusComposer).catch(tell),
    },
    quiet &&
      !conversation.open?.thread.temporary && {
        name: "settle",
        note: "Put this conversation away as settled",
        run: mark("settle", "Settled. A new message brings it back."),
      },
    quiet &&
      !conversation.open?.thread.temporary && {
        name: "archive",
        note: "Take this conversation out of the list",
        run: mark("archive", "Archived. Searching still finds it."),
      },
    answering && {
      name: "stop",
      note: "Stop the reply",
      run: () => void call("agent_cancel", { runId: answering.id }).catch(tell),
    },
  ];
  return list.filter((c): c is SlashCommand => !!c);
}

/** Where a character of a text box is on screen, measured on a copy of the box. */
function placeOf(box: HTMLTextAreaElement, at: number): { left: number; top: number } {
  const copy = document.createElement("div");
  const style = getComputedStyle(box);
  for (const name of ["font", "letter-spacing", "padding", "border", "line-height"] as const) {
    copy.style.setProperty(name, style.getPropertyValue(name));
  }
  Object.assign(copy.style, {
    ...{ position: "fixed", visibility: "hidden", whiteSpace: "pre-wrap", top: "0", left: "0" },
    ...{ overflowWrap: "break-word", boxSizing: "border-box", width: `${box.clientWidth}px` },
  });
  copy.textContent = box.value.slice(0, at);
  const sign = document.createElement("span");
  sign.textContent = "/";
  copy.append(sign);
  document.body.append(copy);
  const place = { left: sign.offsetLeft, top: sign.offsetTop - box.scrollTop };
  copy.remove();
  const edge = box.getBoundingClientRect();
  return { left: edge.left + place.left, top: edge.top + place.top };
}

const WIDTH = 300;

/**
 * What "/" offers, over the place it was typed. The message box keeps the keyboard:
 * the arrows choose, Enter and Tab take, Escape closes.
 */
export function SlashMenu(props: { box: () => HTMLTextAreaElement }) {
  const [typed, setTyped] = createSignal<Typed | null>(null);
  const [at, setAt] = createSignal(0);
  /** Closed with Escape. Opens again with the next "/". */
  const [closed, setClosed] = createSignal<number | null>(null);

  const write = (text: string, caret: number) => {
    const box = props.box();
    patchDraft({ text });
    box.value = text;
    box.setSelectionRange(caret, caret);
    look();
  };
  const enter = (command: SlashCommand) => {
    const now = typed();
    if (!now) return;
    const { value, selectionStart } = props.box();
    const said = `/${command.name} `;
    const text = value.slice(0, now.start) + said + value.slice(selectionStart).trimStart();
    write(text, now.start + said.length);
  };
  const offer = createMemo(() => {
    const now = typed();
    return now && closed() !== now.start ? offerFor(now, commandsNow(), enter) : null;
  });
  const take = (index: number) => {
    const now = offer();
    const item = now?.items[index];
    if (!now || !item) return;
    // The commands themselves only move on to their choices.
    const moves =
      !now.command && commandsNow().some((c) => `/${c.name}` === item.label && c.choices);
    if (!moves) {
      const { value, selectionStart } = props.box();
      const left = without(value, now.typed, selectionStart);
      write(left.text, left.at);
    }
    item.pick();
    if (!moves) {
      const box = props.box();
      // A command may have written something in front of the text.
      queueMicrotask(
        () =>
          box.value !== draft().text || box.setSelectionRange(box.value.length, box.value.length),
      );
    }
  };

  const look = () => {
    const box = props.box();
    const next =
      box.selectionStart === box.selectionEnd ? typedCommand(box.value, box.selectionStart) : null;
    const before = typed();
    if (!next || next.start !== closed()) setClosed(null);
    if (next?.name !== before?.name || next?.rest !== before?.rest) setAt(0);
    setTyped(next);
  };
  /** "/build " at the start of a message is enough. The menu is for who does not know it yet. */
  const onInput = () => {
    look();
    const now = typed();
    if (now?.start !== 0 || now.rest !== "") return;
    const command = commandsNow().find((c) => c.name === now.name);
    if (!command?.run) return;
    const { value, selectionStart } = props.box();
    write(value.slice(selectionStart), 0);
    command.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const now = offer();
    if (!now || e.isComposing || e.altKey || e.ctrlKey || e.shiftKey) return;
    const last = now.items.length - 1;
    if (e.key === "ArrowDown") setAt(at() === last ? 0 : at() + 1);
    else if (e.key === "ArrowUp") setAt(at() === 0 ? last : at() - 1);
    else if (e.key === "Enter" || e.key === "Tab") take(at());
    else if (e.key === "Escape") setClosed(now.typed.start);
    else return;
    // The box itself would send the message, and the surface around it would close.
    e.preventDefault();
    e.stopPropagation();
  };
  const onLeave = () => setTyped(null);

  onMount(() => {
    const box = props.box();
    const hears = { input: onInput, keydown: onKey, click: look, blur: onLeave } as const;
    for (const [name, hear] of Object.entries(hears)) {
      box.addEventListener(name, hear as EventListener);
    }
    box.setAttribute("aria-autocomplete", "list");
    onCleanup(() => {
      for (const [name, hear] of Object.entries(hears)) {
        box.removeEventListener(name, hear as EventListener);
      }
    });
  });
  createEffect(() => {
    const box = props.box();
    if (offer()) {
      box.setAttribute("aria-controls", "cv-slash");
      box.setAttribute("aria-activedescendant", `cv-slash-${at()}`);
    } else {
      box.removeAttribute("aria-controls");
      box.removeAttribute("aria-activedescendant");
    }
  });

  const spot = createMemo(() => {
    const start = offer()?.typed.start;
    if (start === undefined) return {};
    const box = props.box();
    const edge = box.getBoundingClientRect();
    const caret = placeOf(box, start);
    // Inside the box's own width, because a page beside it would draw over the rest.
    const width = Math.min(WIDTH, edge.width);
    return {
      left: `${Math.max(edge.left, Math.min(caret.left - 12, edge.right - width))}px`,
      bottom: `${innerHeight - caret.top + 6}px`,
      width: `${width}px`,
      "max-height": `${Math.max(120, caret.top - 20)}px`,
    };
  });

  return (
    <Show when={offer()}>
      {(now) => (
        <Portal>
          <div class="cv-slash" id="cv-slash" role="listbox" aria-label="Commands" style={spot()}>
            <Show when={now().command}>
              {(command) => <p class="cv-slash-head">{command().note}</p>}
            </Show>
            <For each={now().items.map((i) => i.key)}>
              {(key, i) => {
                const item = () => now().items.find((x) => x.key === key);
                return (
                  // biome-ignore lint/a11y/useFocusableInteractive: the message box keeps the keyboard
                  // biome-ignore lint/a11y/useKeyWithClickEvents: and hears the keys for the menu
                  <div
                    id={`cv-slash-${i()}`}
                    ref={(el) =>
                      createEffect(() => i() === at() && el.scrollIntoView?.({ block: "nearest" }))
                    }
                    role="option"
                    class="cv-slash-row"
                    aria-selected={i() === at()}
                    // Pressing must not take the keyboard from the message box.
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => take(i())}
                  >
                    <span>{item()?.label}</span>
                    <Show when={item()?.note}>
                      <small>{item()?.note}</small>
                    </Show>
                    <Show when={item()?.checked}>
                      <Icon name="check" size={14} />
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Portal>
      )}
    </Show>
  );
}
