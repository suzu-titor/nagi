import { createMemo, createSignal, createUniqueId, Index, Show } from "solid-js";
import type { ToolServer } from "../../lib/commands/tools";
import { Button, Dialog, IconButton } from "../../ui";
import { lineOf, nameFor, pasted, read } from "./line";
import { editing, said, save, setEditing } from "./state";

interface Value {
  name: string;
  value: string;
  /** Nagi has a value under this name, which it does not show. */
  kept: boolean;
}

function Form(props: { of: ToolServer | null; project: { id: string; name: string } | null }) {
  const old = props.of;
  const ids = { line: createUniqueId(), name: createUniqueId(), where: createUniqueId() };
  const [line, setLine] = createSignal(old ? lineOf(old) : "");
  const [name, setName] = createSignal(old?.name ?? "");
  const [values, setValues] = createSignal<Value[]>(
    old?.names.map((n) => ({ name: n, value: "", kept: true })) ?? [],
  );
  const [only, setOnly] = createSignal(false);
  const [others, setOthers] = createSignal(0);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const web = () => read(line()).url !== null;
  const usual = createMemo(() => nameFor(line()));

  const write = (text: string) => {
    const found = pasted(text);
    setOthers(found?.others ?? 0);
    if (!found) return setLine(text);
    setLine(found.line);
    if (!name().trim()) setName(found.name);
    setValues(found.values.map((v) => ({ ...v, kept: false })));
  };
  const change = (at: number, patch: Partial<Value>) =>
    setValues((all) => all.map((v, i) => (i === at ? { ...v, ...patch } : v)));
  const missing = () => values().find((v) => v.name.trim() && !v.value && !v.kept);
  const ready = () => line().trim() !== "" && !missing() && !saving();

  const submit = async () => {
    if (!ready()) return;
    setSaving(true);
    setProblem(null);
    try {
      await save(
        {
          ...{ id: old?.id ?? null, name: name().trim() || usual(), ...read(line()) },
          values: values()
            .filter((v) => v.name.trim())
            .map((v) => ({ name: v.name.trim(), value: v.value || null })),
          onlyIn: old || !only() ? null : (props.project?.id ?? null),
        },
        props.project?.id ?? null,
      );
      setEditing(null);
    } catch (e) {
      setProblem(said(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      size="medium"
      title={old ? `Edit ${old.name}` : "Add a tool server"}
      onClose={() => setEditing(null)}
      footer={
        <>
          <Button kind="quiet" onClick={() => setEditing(null)}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!ready()} onClick={() => void submit()}>
            {old ? "Save and test" : "Add and test"}
          </Button>
        </>
      }
    >
      <form
        class="tool-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label for={ids.line}>Command or address</label>
        <textarea
          id={ids.line}
          class="ui-field tool-line"
          rows={2}
          autofocus
          spellcheck={false}
          placeholder="npx -y @example/tide-server"
          value={line()}
          onInput={(e) => {
            const box = e.currentTarget;
            write(box.value);
            // A pasted piece of JSON becomes the command it holds.
            if (box.value !== line()) box.value = line();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            void submit();
          }}
        />
        <p>
          {others() > 0
            ? `There ${others() === 1 ? "was one more server" : `were ${others()} more servers`} in what you pasted. Add ${others() === 1 ? "it" : "them"} after this one.`
            : "Or paste the piece of JSON from its instructions. Nagi reads the rest from it."}
        </p>

        <label for={ids.name}>Name</label>
        <input
          id={ids.name}
          class="ui-field"
          maxLength={40}
          spellcheck={false}
          placeholder={usual() || "tides"}
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
        />

        <fieldset>
          <legend>{web() ? "Headers" : "Variables"}</legend>
          <Index each={values()}>
            {(v, i) => (
              <div class="tool-value">
                <input
                  class="ui-field"
                  aria-label={`Name ${i + 1}`}
                  spellcheck={false}
                  placeholder={web() ? "Authorization" : "API_KEY"}
                  value={v().name}
                  onInput={(e) => change(i, { name: e.currentTarget.value, kept: false })}
                />
                <input
                  class="ui-field"
                  type="password"
                  autocomplete="off"
                  aria-label={`Value of ${v().name || `name ${i + 1}`}`}
                  placeholder={v().kept ? "Kept. Type to replace it" : "Value"}
                  value={v().value}
                  onInput={(e) => change(i, { value: e.currentTarget.value })}
                />
                <IconButton
                  icon="close"
                  label={`Remove ${v().name || `name ${i + 1}`}`}
                  onClick={() => setValues((all) => all.filter((_, at) => at !== i))}
                />
              </div>
            )}
          </Index>
          <Button
            kind="quiet"
            icon="plus"
            onClick={() => setValues((all) => [...all, { name: "", value: "", kept: false }])}
          >
            {web() ? "Add a header" : "Add a variable"}
          </Button>
          <p>
            {missing()
              ? `${missing()?.name} still needs its value.`
              : "Keys belong here. Nagi seals them for your account on this computer and never shows them again."}
          </p>
        </fieldset>

        <Show when={!old && props.project}>
          {(project) => (
            <>
              <label for={ids.where}>Used in</label>
              <select
                id={ids.where}
                class="ui-select"
                onChange={(e) => setOnly(e.currentTarget.selectedIndex === 1)}
              >
                <option selected={!only()}>All projects</option>
                <option selected={only()}>{`Only ${project().name}`}</option>
              </select>
            </>
          )}
        </Show>
        <Show when={problem()}>
          <p class="tool-problem" role="alert">
            {problem()}
          </p>
        </Show>
      </form>
    </Dialog>
  );
}

/** Writes down a tool server. A new form each time, so nothing of the last one stays. */
export function ServerDialog(props: { project: { id: string; name: string } | null }) {
  return (
    <Show when={editing()} keyed>
      {(of) => <Form of={of === "new" ? null : of} project={props.project} />}
    </Show>
  );
}
