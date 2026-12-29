import { createSignal, createUniqueId, Show } from "solid-js";
import type { Shortcut } from "../../lib/contracts";
import { Button, Dialog, Icon } from "../../ui";
import { putSite } from "./data";
import { isLoopbackHttp, siteLetter, siteName, siteUrl } from "./sites";

export type SiteList = "shortcuts" | "pinnedSites";
export interface SiteEdit {
  list: SiteList;
  /** Missing when adding. */
  site?: Shortcut;
}

const WORDS = {
  shortcuts: { add: "Add shortcut", edit: "Edit shortcut" },
  pinnedSites: { add: "Pin a site", edit: "Edit pinned site" },
};

/** The site's own icon when the page has one, a page icon for local previews, otherwise its first letter. */
export function SiteMark(props: {
  url: string;
  title: string;
  icon?: string | null;
  large?: boolean;
}) {
  const [broken, setBroken] = createSignal<string>();
  return (
    <Show
      when={props.icon && props.icon !== broken() && props.icon}
      fallback={
        <span
          class="sh-mark"
          data-large={props.large ? "" : undefined}
          data-icon={isLoopbackHttp(props.url) ? "" : undefined}
          aria-hidden="true"
        >
          <Show when={isLoopbackHttp(props.url)} fallback={siteLetter(props.url, props.title)}>
            <Icon name="file" size={props.large ? 22 : 15} />
          </Show>
        </span>
      }
    >
      {(src) => {
        const picture = (
          <img
            class="sh-site-icon"
            src={src()}
            alt=""
            draggable={false}
            onError={() => setBroken(src())}
          />
        );
        return props.large ? (
          <span class="sh-mark" data-large="">
            {picture}
          </span>
        ) : (
          picture
        );
      }}
    </Show>
  );
}

function Form(props: { edit: SiteEdit; onClose: () => void }) {
  const id = createUniqueId();
  const [address, setAddress] = createSignal(props.edit.site?.url ?? "");
  const [name, setName] = createSignal(props.edit.site?.title ?? "");
  const [problem, setProblem] = createSignal(false);
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const url = siteUrl(address());
    if (!url) {
      setProblem(true);
      document.getElementById(`${id}-url`)?.focus();
      return;
    }
    const title = name().trim() || siteName(url);
    void putSite(props.edit.list, {
      id: props.edit.site?.id ?? crypto.randomUUID(),
      url,
      title,
    });
    props.onClose();
  };
  return (
    <form id={id} class="sh-form" onSubmit={submit} novalidate>
      <label for={`${id}-url`}>Address</label>
      <input
        id={`${id}-url`}
        type="text"
        autofocus
        spellcheck={false}
        autocomplete="off"
        placeholder="example.com"
        value={address()}
        aria-invalid={problem()}
        aria-describedby={problem() ? `${id}-problem` : undefined}
        onInput={(e) => {
          setAddress(e.currentTarget.value);
          setProblem(false);
        }}
      />
      <Show when={problem()}>
        <p id={`${id}-problem`} class="sh-problem">
          That isn't a web address. Try something like example.com.
        </p>
      </Show>
      <label for={`${id}-name`}>Name</label>
      <input
        id={`${id}-name`}
        type="text"
        autocomplete="off"
        placeholder={siteName(siteUrl(address()) ?? "") || "Uses the address if left empty"}
        value={name()}
        onInput={(e) => setName(e.currentTarget.value)}
      />
      <div class="sh-form-buttons">
        <Button kind="quiet" onClick={() => props.onClose()}>
          Cancel
        </Button>
        <Button kind="primary" type="submit">
          {props.edit.site ? "Save" : props.edit.list === "shortcuts" ? "Add shortcut" : "Pin site"}
        </Button>
      </div>
    </form>
  );
}

export function SiteDialog(props: { edit: SiteEdit | null; onClose: () => void }) {
  return (
    <Show when={props.edit} keyed>
      {(edit) => (
        <Dialog
          open
          title={WORDS[edit.list][edit.site ? "edit" : "add"]}
          onClose={() => props.onClose()}
        >
          <Form edit={edit} onClose={() => props.onClose()} />
        </Dialog>
      )}
    </Show>
  );
}
