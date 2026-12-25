/** Removing what browsing has left on this computer: which kinds, and how far back. */
import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { BrowsingDataKind, BrowsingDataSpan } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { Button, Dialog, showToast } from "../../ui";
import { attempt } from "../shell/data";

const KINDS: { kind: BrowsingDataKind; label: string; note: string }[] = [
  {
    kind: "history",
    label: "History",
    note: "The pages you have visited, closed tabs, and how large you made each site.",
  },
  { kind: "cookies", label: "Cookies and site data", note: "Signs you out of most sites." },
  { kind: "cache", label: "Cached files", note: "Pages may load more slowly once." },
  { kind: "downloads", label: "Downloads list", note: "The files stay on your computer." },
];

const SPANS: { value: BrowsingDataSpan; label: string }[] = [
  { value: "hour", label: "The last hour" },
  { value: "day", label: "The last 24 hours" },
  { value: "week", label: "The last 7 days" },
  { value: "month", label: "The last 4 weeks" },
  { value: "all", label: "Everything" },
];

function Form(props: { onClose: () => void; onDone?: () => void }) {
  const id = createUniqueId();
  const [kinds, setKinds] = createSignal<BrowsingDataKind[]>(["history", "cookies", "cache"]);
  const [span, setSpan] = createSignal<BrowsingDataSpan>("hour");
  const [busy, setBusy] = createSignal(false);
  const toggle = (kind: BrowsingDataKind, on: boolean) =>
    setKinds((now) => (on ? [...now, kind] : now.filter((k) => k !== kind)));

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    setBusy(true);
    const done = await attempt("Couldn't clear that", async () => {
      await call("browsing_data_clear", { kinds: kinds(), span: span() });
      return true;
    });
    setBusy(false);
    if (!done) return;
    showToast("Cleared");
    props.onDone?.();
    props.onClose();
  };

  return (
    <form class="se-clear" onSubmit={submit}>
      <label for={`${id}-span`}>Time</label>
      <select
        id={`${id}-span`}
        class="ui-select"
        onChange={(e) => setSpan(SPANS[e.currentTarget.selectedIndex]?.value ?? "hour")}
      >
        <For each={SPANS}>{(s) => <option selected={s.value === span()}>{s.label}</option>}</For>
      </select>
      <fieldset>
        <legend>What to remove</legend>
        <For each={KINDS}>
          {(item) => (
            <label class="se-check">
              <input
                type="checkbox"
                checked={kinds().includes(item.kind)}
                onChange={(e) => toggle(item.kind, e.currentTarget.checked)}
              />
              <span>
                {item.label}
                <small>{item.note}</small>
              </span>
            </label>
          )}
        </For>
      </fieldset>
      <div class="sh-form-buttons">
        <Button kind="quiet" onClick={() => props.onClose()}>
          Cancel
        </Button>
        <Button kind="danger" type="submit" disabled={busy() || kinds().length === 0}>
          {busy() ? "Clearing…" : "Clear"}
        </Button>
      </div>
    </form>
  );
}

export function ClearData(props: { open: boolean; onClose: () => void; onDone?: () => void }) {
  return (
    <Show when={props.open}>
      <Dialog open title="Clear browsing data" onClose={() => props.onClose()}>
        <Form onClose={() => props.onClose()} onDone={props.onDone} />
      </Dialog>
    </Show>
  );
}
