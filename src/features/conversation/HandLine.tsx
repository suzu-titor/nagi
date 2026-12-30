import { createEffect, Show } from "solid-js";
import { Icon, openMenu } from "../../ui";
import { goesOnIn } from "../handoff/start";
import { getReady } from "../t3";
import {
  alsoGoes,
  builder,
  buildsIn,
  buildsNext,
  handing,
  hasTalk,
  justAsk,
  NEW,
  newName,
  projects,
  setNextChoice,
  setProjectChoice,
  setTalkChoice,
  usesTalk,
  willBuild,
} from "./handing";
import { chosenProvider, conversation, draft } from "./state";

/**
 * Says that Send starts a research or a build rather than asking, where, and whether what was
 * said here goes along. The line of the page, right below, says that of the page.
 */
export function HandLine(props: { onDone: () => void; onLook: () => void }) {
  const press = (work: () => unknown) => () => {
    work();
    props.onDone();
  };
  const chooseProject = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(e.currentTarget, "Build in", [
      {
        label: "A new project",
        checked: !buildsIn(),
        onSelect: press(() => setProjectChoice(NEW)),
      },
      ...projects().map((p) => ({
        label: p.name,
        checked: buildsIn()?.id === p.id,
        onSelect: press(() => setProjectChoice(p.id)),
      })),
    ]);
  const name = () =>
    newName(
      handing()?.parallel?.build ?? buildsNext() ?? draft().text,
      draft().attachments[0]?.title ?? conversation.open?.thread.title ?? "",
    );
  const said = () => {
    if (handing()?.parallel) return "Send starts a build and a research";
    if (handing()?.kind === "build") {
      const who = builder();
      // The picker below names who answers here, which may be someone else.
      const other = who && who.id !== chosenProvider()?.id ? ` with ${who.name}` : "";
      return `Send starts a build${other}`;
    }
    const then = buildsNext() === null ? "" : ", then a build";
    return goesOnIn()
      ? `Send looks this up for this research${then}`
      : `Send starts a research${then}`;
  };

  /** Names what the conversation brings, since none of it stands among what was attached. */
  const brings = () => {
    const { pages, researches } = alsoGoes();
    const count = (n: number, one: string, many: string) =>
      n === 0 ? [] : [n === 1 ? `1 ${one}` : `${n} ${many}`];
    const more = [
      ...count(pages.length, "page", "pages"),
      ...count(researches.length, "research", "researches"),
    ];
    return {
      said: ["This conversation", ...more].join(", ").replace(/, ([^,]*)$/, " and $1"),
      names: [...pages, ...researches].join("\n") || undefined,
    };
  };

  createEffect(() => {
    if (willBuild()) getReady();
  });

  return (
    <Show when={handing()}>
      {(wish) => (
        <fieldset class="cv-hand" aria-label="What Send does">
          <Icon name={wish().kind} size={15} />
          <span class="cv-hand-said" role="status">
            {said()}
          </span>
          <Show when={willBuild()}>
            <button type="button" class="cv-hand-part" aria-haspopup="menu" onClick={chooseProject}>
              {buildsIn() ? `in ${buildsIn()?.name}` : `in a new project, ${name()}`}
              <Icon name="down" size={12} />
            </button>
          </Show>
          <Show when={hasTalk() && !goesOnIn()}>
            <button
              type="button"
              class="cv-hand-part"
              aria-pressed={usesTalk()}
              title={usesTalk() ? brings().names : undefined}
              onClick={press(() => setTalkChoice(!usesTalk()))}
            >
              <Icon name={usesTalk() ? "check" : "plus"} size={12} />
              {usesTalk() ? brings().said : "This conversation"}
            </button>
          </Show>
          <Show when={wish().next !== null}>
            <button
              type="button"
              class="cv-hand-part"
              aria-pressed={buildsNext() !== null}
              onClick={press(() => setNextChoice(buildsNext() === null))}
            >
              <Icon name={buildsNext() === null ? "plus" : "check"} size={12} />
              Build from it
            </button>
          </Show>
          <button type="button" class="cv-hand-part" onClick={() => props.onLook()}>
            See what goes along
          </button>
          <button type="button" class="cv-link cv-hand-not" onClick={press(justAsk)}>
            Just ask instead
          </button>
        </fieldset>
      )}
    </Show>
  );
}
