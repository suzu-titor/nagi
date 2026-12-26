import { Show } from "solid-js";
import { Icon, openMenu } from "../../ui";
import { goesOnIn } from "../handoff/start";
import {
  builder,
  buildsIn,
  handing,
  hasTalk,
  justAsk,
  projects,
  setProjectChoice,
  setTalkChoice,
  usesTalk,
} from "./handing";
import { chosenProvider } from "./state";

/**
 * Says that Send starts a research or a build rather than asking, where, and whether what was
 * said here goes along. The line of the page, right below, says that of the page.
 */
export function HandLine(props: { onDone: () => void }) {
  const press = (work: () => unknown) => () => {
    work();
    props.onDone();
  };
  const chooseProject = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Build in",
      projects().map((p) => ({
        label: p.name,
        checked: buildsIn()?.id === p.id,
        onSelect: press(() => setProjectChoice(p.id)),
      })),
    );
  const said = () => {
    if (handing()?.kind === "build") {
      const who = builder();
      // The picker below names who answers here, which may be someone else.
      const other = who && who.id !== chosenProvider()?.id ? ` with ${who.name}` : "";
      return `Send starts a build${other}`;
    }
    return goesOnIn() ? "Send looks this up for this research" : "Send starts a research";
  };

  return (
    <Show when={handing()}>
      {(wish) => (
        <fieldset class="cv-hand" aria-label="What Send does">
          <Icon name={wish().kind} size={15} />
          <span class="cv-hand-said" role="status">
            {said()}
          </span>
          <Show when={wish().kind === "build" && projects().length > 0}>
            <button type="button" class="cv-hand-part" aria-haspopup="menu" onClick={chooseProject}>
              {buildsIn() ? `in ${buildsIn()?.name}` : "Choose a project"}
              <Icon name="down" size={12} />
            </button>
          </Show>
          <Show when={hasTalk() && !goesOnIn()}>
            <button
              type="button"
              class="cv-hand-part"
              aria-pressed={usesTalk()}
              onClick={press(() => setTalkChoice(!usesTalk()))}
            >
              <Icon name={usesTalk() ? "check" : "plus"} size={12} />
              This conversation
            </button>
          </Show>
          <button type="button" class="cv-link cv-hand-not" onClick={press(justAsk)}>
            Just ask instead
          </button>
        </fieldset>
      )}
    </Show>
  );
}
