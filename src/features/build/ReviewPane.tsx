import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { workspace } from "../../lib/app-state";
import type { DiffSource, WorkState } from "../../lib/commands/build";
import { call, on as hear } from "../../lib/ipc";
import { Button, IconButton, Segmented, showToast } from "../../ui";
import { addContext, threadId } from "../conversation";
import { BranchMenu } from "./BranchMenu";
import { CommitDialog } from "./CommitDialog";
import { DiffComments, pickLine } from "./DiffComments";
import { DiffSources } from "./DiffSources";
import { DiffView } from "./DiffView";
import {
  commentsAsAttachments,
  type DiffLine,
  findInDiff,
  type LineComment,
  parseDiff,
} from "./diff";
import { PullRequestDialog } from "./PullRequest";
import { reviewTick, setWantedDiff, wantedDiff } from "./review-state";
import "./git.css";

/** Narrower than this, a list of files leaves too little for the lines. */
const ROOM = 640;
const fail = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Changes in the folder this conversation works in, with Git actions. */
export function ReviewPane() {
  const trusted = () => {
    const w = workspace();
    return w?.trusted && w.path ? w : null;
  };
  const [source, setSource] = createSignal<DiffSource>({ kind: "uncommitted" });
  const [ignoreSpace, setIgnoreSpace] = createSignal(false);
  const [split, setSplit] = createSignal(false);
  const [wrap, setWrap] = createSignal(true);
  /** What was chosen. Until then the files stand beside the changes where both have room. */
  const [chosen, setTree] = createSignal<boolean>();
  const [roomy, setRoomy] = createSignal(true);
  const tree = () => chosen() ?? roomy();
  const [fold, setFold] = createSignal(false);
  const [comments, setComments] = createSignal<LineComment[]>([]);
  const [picked, setPicked] = createSignal<ReturnType<typeof pickLine> | null>(null);
  const [commitOpen, setCommitOpen] = createSignal(false);
  const [prOpen, setPrOpen] = createSignal(false);
  const [hook, setHook] = createSignal<string | null>(null);
  const [findOpen, setFindOpen] = createSignal(false);
  const [findQuery, setFindQuery] = createSignal("");
  const [findIdx, setFindIdx] = createSignal(0);
  let findInput: HTMLInputElement | undefined;

  const load = async () => {
    const w = trusted();
    if (!w) return null;
    const id = threadId();
    if (id) {
      try {
        const state = await call("work_state", { threadId: id });
        const diff = await call("work_diff", {
          threadId: id,
          source: source(),
          ignoreSpace: ignoreSpace(),
        });
        const commits = await call("git_log", { threadId: id, limit: 40 }).catch(() => []);
        return { state, diff: diff.diff, files: diff.files, commits, repository: true };
      } catch {
        // The core of another worker may not answer yet. Fall back to the project's own Git.
      }
    }
    const status = await call("git_status", { workspaceId: w.id });
    if (!status.repository) {
      return {
        state: null as WorkState | null,
        diff: "",
        files: [],
        commits: [],
        repository: false,
        branch: status.branch,
      };
    }
    const fresh = status.files.filter((f) => f.status === "??").slice(0, 100);
    const parts = await Promise.all([
      call("git_diff", { workspaceId: w.id, path: null }),
      ...fresh.map((f) => call("git_diff", { workspaceId: w.id, path: f.path })),
    ]);
    return {
      state: {
        path: w.path ?? "",
        branch: status.branch,
        base: null,
        added: 0,
        removed: 0,
        files: status.files.length,
        ahead: 0,
        behind: 0,
        remote: null,
        pullRequest: null,
        pullRequestsReason: null,
      } satisfies WorkState,
      diff: parts.join("\n"),
      files: [],
      commits: [],
      repository: true,
    };
  };

  const [data, { refetch }] = createResource(() => {
    const w = trusted();
    return w ? `${w.id}:${threadId() ?? ""}:${JSON.stringify(source())}:${ignoreSpace()}` : null;
  }, load);
  const latest = () => (data.error ? undefined : data.latest);
  const parsedFiles = createMemo(() => parseDiff(latest()?.diff ?? ""));
  const findHits = createMemo(() => (findOpen() ? findInDiff(parsedFiles(), findQuery()) : []));
  const activeHit = () => {
    const hits = findHits();
    if (!hits.length) return null;
    return hits[((findIdx() % hits.length) + hits.length) % hits.length] ?? null;
  };
  const openFind = () => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput?.focus();
      findInput?.select();
    });
  };
  const closeFind = () => {
    setFindOpen(false);
    setFindQuery("");
    setFindIdx(0);
  };
  const stepFind = (dir: 1 | -1) => {
    const len = findHits().length;
    if (!len) return;
    setFindIdx((i) => (i + dir + len) % len);
  };
  const refresh = () => void refetch();
  createEffect(() => {
    const next = wantedDiff();
    if (!next) return;
    setSource(next);
    setWantedDiff(null);
  });
  createEffect(on(reviewTick, refresh, { defer: true }));
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));
  void hear("work:changed", ({ workspaceId }) => {
    if (workspaceId === workspace()?.id) refresh();
  }).then((stop) => onCleanup(stop));

  createEffect(() => {
    const pr = latest()?.state?.pullRequest;
    if (!pr || pr.checks.running === 0) return;
    const t = window.setInterval(refresh, 8000);
    onCleanup(() => clearInterval(t));
  });

  const onComment = (path: string, line: DiffLine, shift: boolean) => {
    setPicked(pickLine(path, line, shift, picked()));
  };
  const sendComments = () => {
    if (!comments().length) {
      showToast("Write a comment on a line first.");
      return;
    }
    for (const item of commentsAsAttachments(comments())) addContext(item);
    setComments([]);
    showToast("The comments are on the next message.");
  };
  const pull = async () => {
    const id = threadId();
    if (!id) return;
    try {
      const said = await call("git_pull", { threadId: id });
      setHook(said || "Pulled.");
      refresh();
    } catch (e) {
      setHook(fail(e));
    }
  };
  const push = async () => {
    const id = threadId();
    if (!id) return;
    try {
      const said = await call("git_push", { threadId: id });
      setHook(said || "Pushed.");
      refresh();
    } catch (e) {
      setHook(fail(e));
    }
  };

  const measure = (el: HTMLElement) => {
    if (typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(() => {
      if (el.clientWidth > 0) setRoomy(el.clientWidth >= ROOM);
    });
    watcher.observe(el);
    onCleanup(() => watcher.disconnect());
  };

  return (
    <section
      class="build-fill"
      aria-label="Changes"
      ref={measure}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          openFind();
        }
      }}
    >
      <header class="build-head git-head">
        <Show when={trusted()}>
          {(w) => (
            <BranchMenu
              workspaceId={w().id}
              threadId={threadId()}
              branch={latest()?.state?.branch ?? null}
              onChanged={refresh}
            />
          )}
        </Show>
        <Show when={latest()}>
          {(d) => {
            const files = parseDiff(d().diff);
            const added =
              d().state?.added ||
              files.reduce(
                (n, f) =>
                  n +
                  f.hunks.reduce((m, h) => m + h.lines.filter((l) => l.kind === "add").length, 0),
                0,
              );
            const removed =
              d().state?.removed ||
              files.reduce(
                (n, f) =>
                  n +
                  f.hunks.reduce(
                    (m, h) => m + h.lines.filter((l) => l.kind === "remove").length,
                    0,
                  ),
                0,
              );
            return (
              <span class="git-counts">
                +{added} −{removed}
                {d().state?.ahead ? ` · ${d().state?.ahead} to push` : ""}
                {d().state?.behind ? ` · ${d().state?.behind} to pull` : ""}
              </span>
            );
          }}
        </Show>
        <span class="git-grow" />
        <Button kind="quiet" data-size="small" onClick={refresh}>
          Refresh
        </Button>
      </header>
      <div class="git-tools">
        <DiffSources
          source={source()}
          commits={latest()?.commits ?? []}
          runId={null}
          base={latest()?.state?.base ?? null}
          onChange={setSource}
        />
        <Segmented
          label="Diff layout"
          look="text"
          value={split() ? "split" : "unified"}
          options={[
            { value: "unified", label: "Unified" },
            { value: "split", label: "Side by side" },
          ]}
          onChange={(v) => setSplit(v === "split")}
        />
        <label class="git-check">
          <input
            type="checkbox"
            checked={ignoreSpace()}
            onChange={(e) => setIgnoreSpace(e.currentTarget.checked)}
          />
          Ignore space
        </label>
        <Button kind="quiet" data-size="small" onClick={() => setTree(!tree())}>
          {tree() ? "Hide files" : "Show files"}
        </Button>
        <Button kind="quiet" data-size="small" onClick={() => setFold((v) => !v)}>
          {fold() ? "Unfold all" : "Fold all"}
        </Button>
        <Button kind="quiet" data-size="small" onClick={() => setWrap((v) => !v)}>
          {wrap() ? "Don't wrap" : "Wrap"}
        </Button>
        <IconButton
          icon="search"
          size={14}
          label="Find in diff"
          keys="Ctrl+F"
          onClick={() => (findOpen() ? closeFind() : openFind())}
        />
      </div>
      <Show when={findOpen()}>
        <search class="diff-find" aria-label="Find in diff">
          <input
            ref={findInput}
            type="text"
            class="diff-find-input"
            placeholder="Find in diff"
            value={findQuery()}
            onInput={(e) => {
              setFindQuery(e.currentTarget.value);
              setFindIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeFind();
              } else if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <span class="diff-find-count">
            {findQuery().trim()
              ? findHits().length
                ? `${(findIdx() % findHits().length) + 1} of ${findHits().length}`
                : "0 matches"
              : ""}
          </span>
          <IconButton
            icon="up"
            size={13}
            label="Previous match"
            disabled={findHits().length === 0}
            onClick={() => stepFind(-1)}
          />
          <IconButton
            icon="down"
            size={13}
            label="Next match"
            disabled={findHits().length === 0}
            onClick={() => stepFind(1)}
          />
          <IconButton icon="close" size={13} label="Close find" onClick={closeFind} />
        </search>
      </Show>
      <Show when={data.error}>
        <p role="alert" class="build-notice">
          {fail(data.error)}
        </p>
      </Show>
      <Show when={hook()}>
        <pre class="git-said" role="status">
          {hook()}
        </pre>
      </Show>
      <div class="build-scroll">
        <Show when={latest()}>
          {(d) => (
            <Show
              when={d().repository}
              fallback={<div class="build-empty">This folder doesn't use Git yet.</div>}
            >
              <Show
                when={
                  (d().diff || d().state?.files) &&
                  (d().diff.length > 0 || (d().state?.files ?? 0) > 0)
                }
                fallback={<div class="build-empty">No changes since the last commit.</div>}
              >
                <DiffView
                  diff={d().diff}
                  split={split()}
                  wrap={wrap()}
                  tree={tree()}
                  closed={fold()}
                  comments={comments()}
                  picked={picked()}
                  onComment={onComment}
                  findQuery={findOpen() ? findQuery() : ""}
                  activeHit={activeHit()}
                />
              </Show>
            </Show>
          )}
        </Show>
        <DiffComments
          comments={comments()}
          draft={picked()}
          onSave={(text) => {
            const p = picked();
            if (!p) return;
            setComments((all) => [
              ...all,
              {
                id: `c${Date.now()}`,
                path: p.path,
                side: p.side,
                from: p.from,
                to: p.to,
                quote: p.quote,
                text,
              },
            ]);
            setPicked(null);
          }}
          onCancel={() => setPicked(null)}
          onRemove={(id) => setComments((all) => all.filter((c) => c.id !== id))}
          onSend={sendComments}
        />
      </div>
      <footer class="git-actions">
        <Button kind="plain" onClick={() => setCommitOpen(true)} disabled={!trusted()}>
          Commit
        </Button>
        <Button kind="quiet" onClick={() => void push()} disabled={!trusted()}>
          Push
        </Button>
        <Button kind="quiet" onClick={() => void pull()} disabled={!trusted()}>
          Pull
        </Button>
        <Button kind="quiet" onClick={() => setPrOpen(true)} disabled={!trusted()}>
          Pull request
        </Button>
        <Show when={latest()?.state?.pullRequest}>
          {(pr) => (
            <span class="git-pr">
              #{pr().number}{" "}
              {pr().checks.failed ? `${pr().checks.failed} failed` : `${pr().checks.passed} passed`}
            </span>
          )}
        </Show>
        <Show when={latest()?.state?.pullRequestsReason}>
          {(reason) => <span class="git-pr">{reason()}</span>}
        </Show>
      </footer>
      <Show when={commitOpen() ? threadId() : null}>
        {(id) => (
          <CommitDialog threadId={id()} onClose={() => setCommitOpen(false)} onDone={refresh} />
        )}
      </Show>
      <Show when={prOpen() ? threadId() : null}>
        {(id) => (
          <PullRequestDialog
            threadId={id()}
            reason={latest()?.state?.pullRequestsReason ?? null}
            existing={latest()?.state?.pullRequest ?? null}
            onClose={() => setPrOpen(false)}
            onDone={refresh}
          />
        )}
      </Show>
    </section>
  );
}
