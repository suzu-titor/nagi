/** The engine searches go to, keywords for the others, and what is offered while typing. */
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import {
  allEngines,
  ENGINES,
  SEARCH,
  type Search,
  type SearchEngine,
} from "../../lib/prefs/search";
import { Button, Dialog, IconButton, showToast } from "../../ui";
import { saveSection, saveSettings } from "../shell/data";
import { searchUrlProblem, siteName } from "../shell/sites";
import { Choice, Group, Row, Toggle } from "./parts";

const KEYWORD = 12;

/** Why a keyword cannot be used, or null. */
export function keywordProblem(search: Search, keyword: string, except: string): string | null {
  if (/\s/.test(keyword)) return "A keyword is one word.";
  const taken = allEngines(search).find(
    (e) => e.id !== except && keyword && e.keyword.toLowerCase() === keyword.toLowerCase(),
  );
  return taken ? `“${keyword}” already searches ${taken.name}.` : null;
}

/** Saves the keyword of a built-in engine or of one the person added. */
function setKeyword(search: Search, engine: SearchEngine, keyword: string): void {
  if (ENGINES.some((e) => e.id === engine.id))
    void saveSection("search", { keywords: { ...search.keywords, [engine.id]: keyword } });
  else
    void saveSection("search", {
      engines: search.engines.map((e) => (e.id === engine.id ? { ...e, keyword } : e)),
    });
}

function EngineForm(props: { engine?: SearchEngine; search: Search; onClose: () => void }) {
  const id = createUniqueId();
  const [name, setName] = createSignal(props.engine?.name ?? "");
  const [url, setUrl] = createSignal(props.engine?.url ?? "");
  const [keyword, setKeywordText] = createSignal(props.engine?.keyword ?? "");
  const [tried, setTried] = createSignal(false);
  const urlProblem = () => searchUrlProblem(url().trim());
  const wordProblem = () => keywordProblem(props.search, keyword().trim(), props.engine?.id ?? "");

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    setTried(true);
    if (urlProblem() || wordProblem()) {
      document.getElementById(`${id}-${urlProblem() ? "url" : "word"}`)?.focus();
      return;
    }
    const engine: SearchEngine = {
      id: props.engine?.id ?? crypto.randomUUID(),
      name: name().trim() || siteName(url().trim().replace("%s", "")),
      url: url().trim(),
      keyword: keyword().trim(),
    };
    const engines = props.search.engines;
    const current = settings()?.searchUrl;
    // The engine in use keeps being the one in use when its address changes.
    if (props.engine && current === props.engine.url) void saveSettings({ searchUrl: engine.url });
    void saveSection("search", {
      engines: props.engine
        ? engines.map((e) => (e.id === engine.id ? engine : e))
        : [...engines, engine],
    });
    props.onClose();
  };

  return (
    <form class="sh-form" onSubmit={submit} novalidate>
      <label for={`${id}-url`}>Search address</label>
      <input
        id={`${id}-url`}
        type="text"
        autofocus
        spellcheck={false}
        autocomplete="off"
        placeholder="https://example.com/search?q=%s"
        value={url()}
        aria-invalid={tried() && urlProblem() !== null}
        aria-describedby={`${id}-url-note`}
        onInput={(e) => setUrl(e.currentTarget.value)}
      />
      <p id={`${id}-url-note`} class={tried() && urlProblem() ? "sh-problem" : "sh-quiet"}>
        {(tried() && urlProblem()) || "%s is replaced with what you search for."}
      </p>
      <label for={`${id}-name`}>Name</label>
      <input
        id={`${id}-name`}
        type="text"
        autocomplete="off"
        placeholder="Uses the site's name if left empty"
        value={name()}
        onInput={(e) => setName(e.currentTarget.value)}
      />
      <label for={`${id}-word`}>Keyword</label>
      <input
        id={`${id}-word`}
        type="text"
        autocomplete="off"
        spellcheck={false}
        maxlength={KEYWORD}
        placeholder="Optional, such as w"
        value={keyword()}
        aria-invalid={wordProblem() !== null}
        onInput={(e) => setKeywordText(e.currentTarget.value)}
      />
      <Show when={wordProblem()}>
        <p class="sh-problem">{wordProblem()}</p>
      </Show>
      <div class="sh-form-buttons">
        <Button kind="quiet" onClick={() => props.onClose()}>
          Cancel
        </Button>
        <Button kind="primary" type="submit">
          {props.engine ? "Save" : "Add engine"}
        </Button>
      </div>
    </form>
  );
}

function Keyword(props: { search: Search; engine: SearchEngine }) {
  const id = createUniqueId();
  const [problem, setProblem] = createSignal<string | null>(null);
  return (
    <>
      <input
        id={id}
        type="text"
        class="se-field se-keyword"
        aria-label={`Keyword for ${props.engine.name}`}
        aria-invalid={problem() !== null}
        aria-describedby={problem() ? `${id}-problem` : undefined}
        autocomplete="off"
        spellcheck={false}
        maxlength={KEYWORD}
        placeholder="None"
        value={props.engine.keyword}
        onChange={(e) => {
          const word = e.currentTarget.value.trim();
          const wrong = keywordProblem(props.search, word, props.engine.id);
          setProblem(wrong);
          if (!wrong) setKeyword(props.search, props.engine, word);
        }}
      />
      <Show when={problem()}>
        <span id={`${id}-problem`} class="se-problem" role="alert">
          {problem()}
        </span>
      </Show>
    </>
  );
}

export function SearchSettings() {
  const search = () => settings()?.search ?? SEARCH;
  const current = () => settings()?.searchUrl ?? ENGINES[0]?.url ?? "";
  const engines = () => allEngines(search());
  const choices = () => {
    const list = engines().map((e) => ({ value: e.url, label: e.name }));
    // An address set by an earlier version stays selectable.
    return list.some((c) => c.value === current())
      ? list
      : [...list, { value: current(), label: siteName(current().replace("%s", "")) }];
  };
  const [adding, setAdding] = createSignal<{ engine?: SearchEngine } | null>(null);

  const remove = (engine: SearchEngine) => {
    const before = search().engines;
    const url = current();
    void saveSection("search", { engines: before.filter((e) => e.id !== engine.id) });
    if (url === engine.url) void saveSettings({ searchUrl: ENGINES[0]?.url ?? url });
    showToast(`Removed ${engine.name}`, {
      action: {
        label: "Undo",
        run: () => {
          void saveSection("search", { engines: before });
          void saveSettings({ searchUrl: url });
        },
      },
    });
  };
  const suggest = (patch: Partial<Search["suggest"]>) =>
    void saveSection("search", { suggest: { ...search().suggest, ...patch } });

  return (
    <>
      <Group title="Search engine">
        <Choice
          label="Search with"
          note="Where words typed in the address field go."
          also="default search engine google bing duckduckgo brave"
          value={current()}
          options={choices()}
          set={(searchUrl) => void saveSettings({ searchUrl })}
        />
      </Group>
      <Group
        title="Keywords"
        note="Type a keyword and a space in the address field to search somewhere else once."
      >
        {/* By their ids, so that a keyword just changed leaves its row where it is. */}
        <For each={engines().map((e) => e.id)}>
          {(id) => (
            <Show when={engines().find((e) => e.id === id)}>
              {(engine) => (
                <Row
                  label={engine().name}
                  also="keyword search engine shortcut"
                  note={siteName(engine().url.replace("%s", ""))}
                >
                  <Keyword search={search()} engine={engine()} />
                  <Show when={!ENGINES.some((e) => e.id === id)}>
                    <IconButton
                      icon="edit"
                      label={`Edit ${engine().name}`}
                      onClick={() => setAdding({ engine: engine() })}
                    />
                    <IconButton
                      icon="trash"
                      label={`Remove ${engine().name}`}
                      onClick={() => remove(engine())}
                    />
                  </Show>
                </Row>
              )}
            </Show>
          )}
        </For>
        <div class="se-actions" data-setting="add own search engine custom">
          <Button icon="plus" onClick={() => setAdding({})}>
            Add a search engine
          </Button>
        </div>
      </Group>
      <Group
        title="Suggestions"
        note="Offered while you type. All of it comes from this computer, and nothing is sent until you press Enter."
      >
        <Toggle
          label="Open tabs"
          also="suggestions autocomplete switch"
          on={search().suggest.tabs}
          set={(tabs) => suggest({ tabs })}
        />
        <Toggle
          label="Bookmarks and saved sites"
          note="Also pinned sites, shortcuts and pages your notes came from."
          also="suggestions autocomplete"
          on={search().suggest.bookmarks}
          set={(bookmarks) => suggest({ bookmarks })}
        />
        <Toggle
          label="History"
          also="suggestions autocomplete visited"
          on={search().suggest.history}
          set={(history) => suggest({ history })}
        />
      </Group>
      <Show when={adding()} keyed>
        {(edit) => (
          <Dialog
            open
            title={edit.engine ? "Edit search engine" : "Add a search engine"}
            onClose={() => setAdding(null)}
          >
            <EngineForm engine={edit.engine} search={search()} onClose={() => setAdding(null)} />
          </Dialog>
        )}
      </Show>
    </>
  );
}
