import { Show } from "solid-js";
import { Icon, openMenu } from "../../ui";
import { goesOnIn } from "../handoff/start";
import { siteName } from "../shell/sites";
import {
  builder,
  buildsIn,
  handing,
  hasTalk,
  justAsk,
  projects,
  setPageChoice,
  setProjectChoice,
  setTalkChoice,
  usesPage,
  usesTalk,
} from "./handing";
import type { PageBeside } from "./page";

/**
 * Says that Send starts a research or a build rather than asking, what goes along, and
 * where. Each part can be changed right here, and so can the whole of it.
 */
export function HandLine(props: { page: PageBeside; onDone: () => void }) {
  const press = (work: () => unknown) => () => {
    work();
    props.onDone();
  };
  const page = () => props.page;
  const takesPage = () => usesPage() && page().state() !== "left" && page().state() !== "off";
  const togglePage = () => {
    if (takesPage()) return setPageChoice(false);
    setPageChoice(true);
    if (page().state() === "left") page().putBack();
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
    if (handing()?.kind === "build") return `Send lets ${builder()?.name ?? "an agent"} build`;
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
          <Show when={page().here()}>
            {(here) => (
              <button
                type="button"
                class="cv-hand-part"
                aria-pressed={takesPage()}
                title={`${here().title}, ${siteName(here().url)}`}
                onClick={press(togglePage)}
              >
                <Icon name={takesPage() ? "check" : "plus"} size={12} />
                This page
              </button>
            )}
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
