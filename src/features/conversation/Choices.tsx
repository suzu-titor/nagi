/** Questions an agent asks in words: something to choose from, or words of the person's own. */
import { createSignal, For, Show } from "solid-js";
import type { T3Question } from "../../lib/commands/t3";
import { Button } from "../../ui";

type Given = Record<string, string | string[]>;

export function Choices(props: {
  questions: readonly T3Question[];
  locked: boolean;
  onAnswer: (answers: Given) => void;
}) {
  const [chosen, setChosen] = createSignal<Record<string, readonly string[]>>({});
  const [words, setWords] = createSignal<Record<string, string>>({});
  const of = (q: T3Question) => chosen()[q.id] ?? [];
  const own = (q: T3Question) => (words()[q.id] ?? "").trim();
  /** Words of one's own stand for the whole answer, except beside several choices. */
  const given = (q: T3Question): string | string[] => {
    if (q.several) return [...of(q), ...(own(q) ? [own(q)] : [])];
    return own(q) || (of(q)[0] ?? "");
  };
  const complete = () => props.questions.every((q) => given(q).length > 0);
  const send = () =>
    complete() && props.onAnswer(Object.fromEntries(props.questions.map((q) => [q.id, given(q)])));

  const choose = (q: T3Question, value: string) => {
    const now = of(q);
    const next = !q.several
      ? [value]
      : now.includes(value)
        ? now.filter((v) => v !== value)
        : [...now, value];
    setChosen((all) => ({ ...all, [q.id]: next }));
    if (!q.several) setWords((all) => ({ ...all, [q.id]: "" }));
  };

  return (
    <form
      class="cv-choices"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <For each={props.questions}>
        {(q) => (
          <fieldset>
            <legend>{q.question}</legend>
            <For each={q.options}>
              {(option) => (
                <label>
                  <input
                    type={q.several ? "checkbox" : "radio"}
                    name={q.id}
                    checked={of(q).includes(option.value) && (q.several || !own(q))}
                    onChange={() => choose(q, option.value)}
                  />
                  <span>
                    {option.label}
                    <Show when={option.description}>
                      {(about) => <span class="cv-hint">{about()}</span>}
                    </Show>
                  </span>
                </label>
              )}
            </For>
            <Show when={q.own}>
              <input
                type="text"
                aria-label={`Something else: ${q.question}`}
                placeholder={q.options.length ? "Something else" : "Your answer"}
                maxLength={4_000}
                value={words()[q.id] ?? ""}
                onInput={(e) => {
                  const text = e.currentTarget.value;
                  setWords((all) => ({ ...all, [q.id]: text }));
                }}
              />
            </Show>
          </fieldset>
        )}
      </For>
      <div class="cv-actions">
        <Button kind="primary" type="submit" disabled={props.locked || !complete()}>
          Answer
        </Button>
      </div>
    </form>
  );
}
