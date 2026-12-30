import { createMemo, createSignal, Show } from "solid-js";
import type { Typing } from "./mentions";
import { OfferedRows, useOffered } from "./Offered";
import { hasSkills, lookForSkills, skillAt, skillsNow } from "./skills";
import { patchDraft } from "./state";

const MOST = 40;

/** What "$" offers, as a drawer on the box: the skills of the agent that will build. */
export function SkillMenu(props: { box: () => HTMLTextAreaElement }) {
  const [typing, setTyping] = createSignal<Typing | null>(null);
  const [closed, setClosed] = createSignal<number | null>(null);
  const now = () => {
    const at = typing();
    return at && closed() !== at.start && hasSkills() ? at : null;
  };
  const rows = createMemo(() => {
    const at = now();
    if (!at) return null;
    const query = at.query.toLowerCase();
    const fits = (skillsNow()?.skills ?? []).filter((s) => s.name.toLowerCase().includes(query));
    // Those that begin with it first.
    const rank = (name: string) => (name.toLowerCase().startsWith(query) ? 0 : 1);
    const all = fits
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
      .slice(0, MOST)
      .map((s) => ({ key: s.name, label: s.name, note: s.note, icon: "sparkles" as const }));
    return all.length ? all : null;
  });

  lookForSkills(() => typing() !== null);
  const look = () => {
    const box = props.box();
    const at = box.selectionStart;
    const next = at === box.selectionEnd ? skillAt(box.value, at) : null;
    if (next?.start !== closed()) setClosed(null);
    if (next?.query !== typing()?.query) list.first();
    setTyping(next);
  };
  const take = (index: number) => {
    const row = rows()?.[index];
    const at = typing();
    if (!row || !at) return;
    const box = props.box();
    const rest = box.value.slice(box.selectionStart).replace(/^ /, "");
    const text = `${box.value.slice(0, at.start)}$${row.label} ${rest}`;
    const caret = at.start + row.label.length + 2;
    setTyping(null);
    patchDraft({ text });
    box.value = text;
    box.setSelectionRange(caret, caret);
  };
  const list = useOffered({
    ...{ id: "bc-skills", box: () => props.box(), look, rows, take },
    close: () => setClosed(typing()?.start ?? null),
    leave: () => setTyping(null),
  });

  return (
    <Show
      when={rows()}
      fallback={
        <Show when={now()?.query === "" && !skillsNow()}>
          <div class="bc-menu" role="status">
            <p class="cv-slash-head">Looking for skills…</p>
          </div>
        </Show>
      }
    >
      {(found) => (
        <div class="bc-menu" id="bc-skills" role="listbox" aria-label="Skills">
          <OfferedRows id="bc-skills" rows={found()} now={list.now()} onTake={take} />
        </div>
      )}
    </Show>
  );
}
