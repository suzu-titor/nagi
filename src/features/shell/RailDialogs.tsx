import { open as openFolderPicker } from "@tauri-apps/plugin-dialog";
import { createEffect, createResource, createSignal, For, Show } from "solid-js";
import type { GithubRepo, ProjectDefaults, ProjectPlaceDefault } from "../../lib/commands/threads";
import type { Permission, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Dialog, Icon, showToast } from "../../ui";
import { providers } from "../conversation";
import { setTrusted } from "./data";
import { ProjectTile } from "./ProjectTile";
import {
  chooseLogo,
  createProjectFolder,
  lookOf,
  saveProjectDefaults,
  setLogo,
  setProjectIcon,
  startClone,
} from "./rail";
import { GROUP_ICONS } from "./ThreadGroupDialog";
import { setScriptsOpen } from "./tools";

type AddTab = "choose" | "new" | "clone" | "github";

const CLONE_URL_RE =
  /^(https:\/\/[^/\s]+\/\S+|ssh:\/\/[^/\s]+\/\S+|[\w.-]+@[\w.-]+:[^/\s]\S*|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\.git)?)$/;
const PROJECT_EMOJIS = ["🧭", "🌊", "🔧", "📦", "🚀", "⚡", "🌿", "🧪", "📐", "🎯"] as const;

/**
 * Dialog for adding a project: open a local folder, create a brand-new Git
 * project (folder, git init, README.md, first commit), or clone an HTTPS/SSH
 * repository in the background.
 */
export function AddProjectDialog(props: {
  open: boolean;
  onClose: () => void;
  onOpenLocal: () => void;
  onReady: (project: Workspace, firstMessage?: string) => void;
}) {
  const [tab, setTab] = createSignal<AddTab>("choose");
  const [name, setName] = createSignal("");
  const [parentPath, setParentPath] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [firstMessage, setFirstMessage] = createSignal("");
  const [ghFilter, setGhFilter] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const [ghRepos] = createResource(
    () => props.open && tab() === "github",
    async () => {
      try {
        return {
          repos: await call("github_repos", { query: null }),
          reason: null as string | null,
        };
      } catch (e) {
        return {
          repos: [] as GithubRepo[],
          reason:
            e instanceof Error
              ? e.message
              : "GitHub CLI is not signed in. You can still paste an owner/repo or Git URL.",
        };
      }
    },
  );

  const filteredGh = () => {
    const list = ghRepos()?.repos ?? [];
    const q = ghFilter().trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.nameWithOwner.toLowerCase().includes(q) ||
        (r.description ?? "").toLowerCase().includes(q),
    );
  };

  createEffect(() => {
    if (!props.open) return;
    setTab("choose");
    setName("");
    setUrl("");
    setFirstMessage("");
    setGhFilter("");
    setError(null);
    setBusy(false);
  });

  const pickParent = async () => {
    try {
      const picked = await openFolderPicker({
        directory: true,
        multiple: false,
        title: "Choose a parent folder",
      });
      if (typeof picked === "string") {
        setParentPath(picked);
        setError(null);
      }
    } catch {
      setError("Could not open the folder picker.");
    }
  };

  const submitNew = async (e?: Event) => {
    e?.preventDefault();
    const cleanName = name().trim();
    const parent = parentPath().trim();
    if (!cleanName) {
      setError("Enter a project name.");
      return;
    }
    if (!parent) {
      setError("Choose a parent folder.");
      return;
    }
    setBusy(true);
    setError(null);
    const created = await createProjectFolder(parent, cleanName);
    setBusy(false);
    if (created) {
      props.onClose();
      props.onReady(created);
    }
  };

  const submitClone = (e?: Event) => {
    e?.preventDefault();
    const cleanUrl = url().trim();
    const parent = parentPath().trim();
    if (!cleanUrl || !CLONE_URL_RE.test(cleanUrl)) {
      setError("Enter an HTTPS, SSH, or GitHub owner/repo address.");
      return;
    }
    if (!parent) {
      setError("Choose a parent folder to clone into.");
      return;
    }
    props.onClose();
    startClone(cleanUrl, parent, name().trim() || undefined, props.onReady, firstMessage());
  };

  return (
    <Dialog
      open={props.open}
      title={
        tab() === "choose"
          ? "Add project"
          : tab() === "new"
            ? "New project"
            : tab() === "github"
              ? "Clone from GitHub"
              : "Clone repository"
      }
      onClose={props.onClose}
      footer={
        <Show when={tab() !== "choose"}>
          <Button kind="quiet" onClick={() => setTab("choose")}>
            Back
          </Button>
          <Show when={tab() === "new"}>
            <Button kind="primary" disabled={busy()} onClick={() => void submitNew()}>
              {busy() ? "Creating…" : "Create project"}
            </Button>
          </Show>
          <Show when={tab() === "clone" || tab() === "github"}>
            <Button kind="primary" onClick={() => submitClone()}>
              Clone in background
            </Button>
          </Show>
        </Show>
      }
    >
      <Show when={tab() === "choose"}>
        <div class="rl-add-choices">
          <button
            type="button"
            class="rl-add-choice"
            onClick={() => {
              props.onClose();
              props.onOpenLocal();
            }}
          >
            <Icon name="folder" size={16} />
            <span class="rl-add-copy">
              <strong>Open local folder</strong>
              <span>Choose an existing folder on this computer</span>
            </span>
          </button>
          <button
            type="button"
            class="rl-add-choice"
            onClick={() => {
              setError(null);
              setTab("new");
            }}
          >
            <Icon name="folderPlus" size={16} />
            <span class="rl-add-copy">
              <strong>New project</strong>
              <span>Create a folder with Git, a README, and an initial commit</span>
            </span>
          </button>
          <button
            type="button"
            class="rl-add-choice"
            onClick={() => {
              setError(null);
              setTab("clone");
            }}
          >
            <Icon name="link" size={16} />
            <span class="rl-add-copy">
              <strong>Clone from Git URL</strong>
              <span>Clone an HTTPS, SSH, or owner/repo address in the background</span>
            </span>
          </button>
          <button
            type="button"
            class="rl-add-choice"
            onClick={() => {
              setError(null);
              setTab("github");
            }}
          >
            <Icon name="branch" size={16} />
            <span class="rl-add-copy">
              <strong>Clone from GitHub</strong>
              <span>Pick a repository from your signed-in GitHub CLI account</span>
            </span>
          </button>
        </div>
      </Show>

      <Show when={tab() === "new"}>
        <form class="rl-form" onSubmit={(e) => void submitNew(e)}>
          <label class="rl-field">
            <span>Project name</span>
            <input
              type="text"
              placeholder="my-project"
              value={name()}
              onInput={(e) => {
                setName(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>
          <label class="rl-field">
            <span>Location</span>
            <div class="rl-path-row">
              <input
                type="text"
                placeholder="Choose a parent folder"
                value={parentPath()}
                onInput={(e) => {
                  setParentPath(e.currentTarget.value);
                  setError(null);
                }}
              />
              <Button kind="quiet" onClick={() => void pickParent()}>
                Browse…
              </Button>
            </div>
          </label>
          <Show when={error()}>
            {(msg) => (
              <p class="rl-form-error" role="alert">
                {msg()}
              </p>
            )}
          </Show>
        </form>
      </Show>

      <Show when={tab() === "clone" || tab() === "github"}>
        <form class="rl-form" onSubmit={submitClone}>
          <p class="rl-form-note">
            Only HTTPS, SSH, and GitHub owner/repo addresses are accepted. Nothing from the
            repository runs until you trust it.
          </p>
          <Show when={tab() === "github"}>
            <label class="rl-field">
              <span>Your GitHub repositories</span>
              <input
                type="text"
                placeholder="Filter repositories…"
                value={ghFilter()}
                onInput={(e) => setGhFilter(e.currentTarget.value)}
              />
            </label>
            <Show
              when={!ghRepos.loading}
              fallback={<p class="rl-form-note">Loading repositories…</p>}
            >
              <Show
                when={filteredGh().length > 0}
                fallback={
                  <p class="rl-form-note">
                    {ghRepos()?.reason ?? "No matching repositories. Enter owner/repo below."}
                  </p>
                }
              >
                <ul class="rl-gh-list" aria-label="GitHub repositories">
                  <For each={filteredGh()}>
                    {(repo) => (
                      <li>
                        <button
                          type="button"
                          class="rl-gh-row"
                          data-selected={url() === repo.url ? "" : undefined}
                          onClick={() => {
                            setUrl(repo.url);
                            setError(null);
                          }}
                        >
                          <strong>{repo.nameWithOwner}</strong>
                          <Show when={repo.description}>
                            {(d) => <span class="rl-gh-desc">{d()}</span>}
                          </Show>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </Show>
          <label class="rl-field">
            <span>Git address</span>
            <input
              type="text"
              placeholder="owner/repo or https://github.com/owner/repo.git"
              value={url()}
              onInput={(e) => {
                setUrl(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>
          <label class="rl-field">
            <span>Location</span>
            <div class="rl-path-row">
              <input
                type="text"
                placeholder="Choose a parent folder"
                value={parentPath()}
                onInput={(e) => {
                  setParentPath(e.currentTarget.value);
                  setError(null);
                }}
              />
              <Button kind="quiet" onClick={() => void pickParent()}>
                Browse…
              </Button>
            </div>
          </label>
          <label class="rl-field">
            <span>Folder name (optional)</span>
            <input
              type="text"
              placeholder="Derived from the repository name"
              value={name()}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <label class="rl-field">
            <span>First message while cloning (optional)</span>
            <input
              type="text"
              placeholder="Start writing what you want to build once it finishes"
              value={firstMessage()}
              onInput={(e) => setFirstMessage(e.currentTarget.value)}
            />
          </label>
          <Show when={error()}>
            {(msg) => (
              <p class="rl-form-error" role="alert">
                {msg()}
              </p>
            )}
          </Show>
        </form>
      </Show>
    </Dialog>
  );
}

/** Per-project settings dialog: picture, default place, model, permission, and trust. */
export function ProjectSettingsDialog(props: { project: Workspace | null; onClose: () => void }) {
  const [place, setPlace] = createSignal<ProjectPlaceDefault | "">("");
  const [provider, setProvider] = createSignal("");
  const [model, setModel] = createSignal("");
  const [permission, setPermission] = createSignal<Permission | "">("");
  const [saving, setSaving] = createSignal(false);

  createEffect(() => {
    const p = props.project;
    if (!p) return;
    const look = lookOf(p.id);
    setPlace(look?.defaultPlace ?? "");
    setProvider(look?.defaultProvider ?? "");
    setModel(look?.defaultModel ?? "");
    setPermission(look?.defaultPermission ?? "");
    setSaving(false);
  });

  const availableProviders = () => providers() ?? [];
  const modelsForProvider = () =>
    availableProviders().find((p) => p.id === provider())?.models ?? [];

  const save = async () => {
    const p = props.project;
    if (!p) return;
    setSaving(true);
    const defaults: ProjectDefaults = {
      defaultPlace: (place() || null) as ProjectPlaceDefault | null,
      defaultProvider: provider() || null,
      defaultModel: provider() && model() ? model() : null,
      defaultPermission: (permission() || null) as Permission | null,
    };
    const ok = await saveProjectDefaults(p.id, defaults);
    setSaving(false);
    if (ok) {
      showToast(`Saved settings for ${p.name}`);
      props.onClose();
    }
  };

  return (
    <Dialog
      open={props.project !== null}
      title={props.project ? `${props.project.name} settings` : "Project settings"}
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" disabled={saving()} onClick={() => void save()}>
            {saving() ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <Show when={props.project}>
        {(proj) => {
          const look = () => lookOf(proj().id);
          return (
            <div class="rl-form">
              <div class="rl-proj-logo-row">
                <ProjectTile project={proj()} />
                <div class="rl-proj-logo-meta">
                  <strong dir="auto">{proj().name}</strong>
                  <span class="rl-hover-mono">{proj().path}</span>
                </div>
                <div class="rl-proj-logo-btns">
                  <Button kind="quiet" onClick={() => chooseLogo(proj())}>
                    Choose picture…
                  </Button>
                  <Show when={look()?.logo || look()?.icon}>
                    <Button
                      kind="quiet"
                      onClick={() => {
                        if (look()?.logo) void setLogo(proj(), null);
                        if (look()?.icon) void setProjectIcon(proj(), null);
                      }}
                    >
                      Use letters
                    </Button>
                  </Show>
                </div>
              </div>

              <div class="rl-field">
                <span>Icon or emoji</span>
                <div class="rl-icon-grid">
                  <For each={GROUP_ICONS.slice(0, 10)}>
                    {(item) => {
                      const spec = `icon:${item.id}`;
                      return (
                        <button
                          type="button"
                          class="rl-icon-pick"
                          aria-label={item.label}
                          aria-pressed={look()?.icon === spec && !look()?.logo}
                          title={item.label}
                          data-selected={look()?.icon === spec && !look()?.logo ? "" : undefined}
                          onClick={() => void setProjectIcon(proj(), spec)}
                        >
                          <Icon name={item.id} size={14} />
                        </button>
                      );
                    }}
                  </For>
                </div>
                <div class="rl-emoji-row">
                  <For each={PROJECT_EMOJIS}>
                    {(emoji) => {
                      const spec = `emoji:${emoji}`;
                      return (
                        <button
                          type="button"
                          class="rl-icon-pick"
                          aria-label={`Emoji ${emoji}`}
                          aria-pressed={look()?.icon === spec && !look()?.logo}
                          data-selected={look()?.icon === spec && !look()?.logo ? "" : undefined}
                          onClick={() => void setProjectIcon(proj(), spec)}
                        >
                          {emoji}
                        </button>
                      );
                    }}
                  </For>
                </div>
              </div>

              <label class="rl-field">
                <span>Default work place</span>
                <select
                  value={place()}
                  onChange={(e) => setPlace(e.currentTarget.value as ProjectPlaceDefault | "")}
                >
                  <option value="">Follow global setting</option>
                  <option value="project">Project folder</option>
                  <option value="worktree">New worktree</option>
                  <option value="copy">Nagi's copy</option>
                </select>
              </label>

              <div class="rl-form-row">
                <label class="rl-field">
                  <span>Default agent</span>
                  <select
                    value={provider()}
                    onChange={(e) => {
                      setProvider(e.currentTarget.value);
                      setModel("");
                    }}
                  >
                    <option value="">Follow global setting</option>
                    <For each={availableProviders()}>
                      {(item) => <option value={item.id}>{item.name}</option>}
                    </For>
                  </select>
                </label>

                <label class="rl-field">
                  <span>Default model</span>
                  <select
                    value={model()}
                    disabled={!provider() || modelsForProvider().length === 0}
                    onChange={(e) => setModel(e.currentTarget.value)}
                  >
                    <option value="">Agent default</option>
                    <For each={modelsForProvider()}>
                      {(m) => <option value={m.id}>{m.name}</option>}
                    </For>
                  </select>
                </label>
              </div>

              <label class="rl-field">
                <span>Default permissions</span>
                <select
                  value={permission()}
                  onChange={(e) => setPermission(e.currentTarget.value as Permission | "")}
                >
                  <option value="">Follow global setting</option>
                  <option value="all">Ask for everything</option>
                  <option value="edits">Ask before commands</option>
                  <option value="auto">Full autopilot</option>
                </select>
              </label>

              <div class="rl-trust-row">
                <div>
                  <strong>Project scripts</strong>
                  <p class="rl-form-note">
                    Run dev servers, tests, or worktree setup commands with one click.
                  </p>
                </div>
                <Button
                  kind="quiet"
                  onClick={() => {
                    props.onClose();
                    setScriptsOpen(true);
                  }}
                >
                  Manage scripts…
                </Button>
              </div>

              <div class="rl-trust-row">
                <div>
                  <strong>Project trust</strong>
                  <p class="rl-form-note">
                    {proj().trusted
                      ? "Builds, Git, terminal, and preview are allowed in this folder."
                      : "This folder is not trusted yet. Nagi can answer questions here, and build once you trust it."}
                  </p>
                </div>
                <Button kind="quiet" onClick={() => void setTrusted(proj(), !proj().trusted)}>
                  {proj().trusted ? "Stop trusting" : "Trust project"}
                </Button>
              </div>
            </div>
          );
        }}
      </Show>
    </Dialog>
  );
}
