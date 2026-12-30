/**
 * What other programs on this computer hold: threads of T3 Code, vaults of Obsidian and an export
 * from Notion. What is found has a line of its own, and one press brings it over.
 */
import { open } from "@tauri-apps/plugin-dialog";
import { createSignal, For, type JSX, onMount, Show } from "solid-js";
import type { T3Project, Vault } from "../../lib/commands/system";
import type { Imported } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Button, Icon } from "../../ui";
import { Toggle } from "../settings/parts";
import { sayPages, sayWaiting } from "./model";
import { ProgramMark } from "./ProgramMark";
import { T3Dialog } from "./T3Dialog";

function Line(props: {
  mark: JSX.Element;
  name: string;
  says: string;
  title?: string;
  children: JSX.Element;
}) {
  return (
    <li class="wl-found-row" title={props.title}>
      <span class="wl-mark" data-plain="" aria-hidden="true">
        {props.mark}
      </span>
      <span class="wl-what">
        <span>{props.name}</span>
        <small role="status">{props.says}</small>
      </span>
      {props.children}
    </li>
  );
}

/** A line whose pages go into notebooks of Study. */
function Pages(props: {
  mark: JSX.Element;
  name: string;
  says: string;
  title?: string;
  button: string;
  /** They were brought over some time ago, so only a second copy is left to ask for. */
  had?: boolean;
  hide: boolean;
  /** Where the pages are. Null when the person chose nothing after all. */
  from: () => Promise<string | null>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [said, setSaid] = createSignal<string | null>(null);
  /** Pages that are here already, which are brought again only when that is asked for. */
  const [twice, setTwice] = createSignal<string | null>(null);

  const bring = async (path: string | null, again = false) => {
    if (!path || busy()) return;
    setBusy(true);
    setTwice(null);
    setSaid("Bringing the pages over…");
    try {
      const { id } = await call("space_open", { id: "study" });
      const got: Imported = await call("note_import", {
        ...{ workspaceId: id, directory: path, hide: props.hide, again },
      });
      setSaid(sayPages(got));
      if (got.had && !got.pages) setTwice(path);
    } catch (cause) {
      setSaid(cause instanceof AppError ? cause.message : "Those pages could not be brought over.");
    } finally {
      setBusy(false);
    }
  };
  const choose = () =>
    void props.from().then(
      (path) => bring(path),
      () => setSaid("The window to choose it did not open. Try again."),
    );

  return (
    <Line
      mark={props.mark}
      name={props.name}
      says={said() ?? (props.had ? "In Nagi already" : props.says)}
      title={props.title}
    >
      <Show
        when={twice()}
        fallback={
          <Button disabled={busy()} aria-label={`${props.button}: ${props.name}`} onClick={choose}>
            {props.button}
          </Button>
        }
      >
        {(path) => (
          <Button disabled={busy()} onClick={() => void bring(path(), true)}>
            Bring a second copy
          </Button>
        )}
      </Show>
    </Line>
  );
}

const picked = (path: string | string[] | null) => (typeof path === "string" ? path : null);
const pickVault = () =>
  open({ directory: true, multiple: false, title: "Choose the folder of an Obsidian vault" }).then(
    picked,
  );
const pickExport = () =>
  open({
    ...{ multiple: false, title: "Choose the zip that Notion exported" },
    filters: [{ name: "Export from Notion", extensions: ["zip"] }],
  }).then(picked);

export function ProgramsSheet() {
  const [t3Here, setT3Here] = createSignal(false);
  const [projects, setProjects] = createSignal<T3Project[] | null>(null);
  const [choosing, setChoosing] = createSignal(false);
  const [vaults, setVaults] = createSignal<Vault[]>([]);
  const [hide, setHide] = createSignal(false);

  const count = () =>
    call("bring_t3_look").then(setProjects, () => {
      // Why it could not be read is said where the threads are chosen.
    });
  onMount(() => {
    void call("bring_t3_here").then(
      (here) => {
        setT3Here(here === true);
        if (here === true) void count();
      },
      () => {},
    );
    void call("bring_vaults").then(
      (found) => setVaults(found ?? []),
      () => {},
    );
  });

  return (
    <>
      <div class="wl-rows">
        <Toggle
          label="Hide the notes you bring from AI"
          note="No assistant is given them. You can change it for each notebook."
          on={hide()}
          set={setHide}
        />
      </div>
      <ul class="wl-choices" aria-label="Notes and conversations">
        <Show when={t3Here()}>
          <Line
            mark={<Icon name="agent" size={20} />}
            name="T3 Code threads"
            says={sayWaiting(projects())}
          >
            <Button onClick={() => setChoosing(true)}>Choose threads…</Button>
          </Line>
        </Show>
        <For
          each={vaults()}
          fallback={
            <Pages
              mark={<ProgramMark program="obsidian" size={22} />}
              name="Obsidian"
              says="Choose the folder of your vault. It stays as it is."
              button="Choose vault…"
              hide={hide()}
              from={pickVault}
            />
          }
        >
          {(vault) => (
            <Pages
              mark={<ProgramMark program="obsidian" size={22} />}
              name={vault.name}
              says="Obsidian vault on this computer"
              title={vault.path}
              button={vault.brought ? "Bring what is new" : "Bring over"}
              had={vault.brought}
              hide={hide()}
              from={async () => vault.path}
            />
          )}
        </For>
        <Pages
          mark={<ProgramMark program="notion" size={22} />}
          name="Notion"
          says="In Notion, export as Markdown and CSV. Then choose the zip here."
          button="Choose export…"
          hide={hide()}
          from={pickExport}
        />
      </ul>
      <T3Dialog
        open={choosing()}
        onClose={() => {
          setChoosing(false);
          void count();
        }}
      />
    </>
  );
}
