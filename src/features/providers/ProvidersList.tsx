/**
 * Shared assistant connection panel used in both Welcome and Settings.
 * Detects installed assistants via their official CLI status commands, lets the
 * person connect or install without admin rights, and lets them pick a usual one.
 */
import { createSignal, For, lazy, onMount, Show } from "solid-js";
import type { AgentProvider } from "../../lib/contracts";
import { Button } from "../../ui";
import { ProviderMark } from "../conversation/ProviderMark";
import { accountName } from "./names";
import { SignIn } from "./SignIn";
import {
  capabilitiesSummary,
  connectedProviders,
  loadProviders,
  providerState,
  providers,
  providersError,
  providersLoading,
  setUsualProvider,
  stateLabel,
  usualProviderId,
} from "./state";
import "./providers.css";

/** The terminal it shows is large, and few ever see it. */
const SetupTerminal = lazy(() =>
  import("./SetupTerminal").then((m) => ({ default: m.SetupTerminal })),
);

type ActiveSetup = {
  id: AgentProvider["id"];
  action: "install" | "login";
};

export function ProvidersList(props: {
  /** Compact layout for the Welcome sheet; full layout for Settings. */
  compact?: boolean;
  /** Optional extra note per provider (for example, why current approval settings exclude it). */
  noteFor?: (provider: AgentProvider) => string | null;
}) {
  /** Provider whose official installer command is being reviewed before running. */
  const [confirmInstall, setConfirmInstall] = createSignal<AgentProvider["id"] | null>(null);
  /** The one that is being installed or signed in to. */
  const [active, setActive] = createSignal<ActiveSetup | null>(null);

  onMount(() => {
    if (!providers()) void loadProviders().catch(() => {});
  });

  const checkAgain = () => void loadProviders(true).catch(() => {});
  const connected = () => connectedProviders();
  const usual = () => usualProviderId();

  const startSetup = (provider: AgentProvider, action: "install" | "login") => {
    setConfirmInstall(null);
    setActive({ id: provider.id, action });
  };

  const lookAgain = async (id: AgentProvider["id"]) => {
    const list = await loadProviders(true).catch(() => []);
    const now = list.find((p) => p.id === id);
    return now && providerState(now);
  };
  /** Installing it is only half of the way, so the sign-in follows by itself. */
  const installed = async (id: AgentProvider["id"], ok: boolean) => {
    if (!ok) return;
    const state = await lookAgain(id);
    if (active()?.id !== id || state === "setup_required" || state === "unavailable") return;
    setActive(state === "connect" ? { id, action: "login" } : null);
  };
  const signedIn = async (id: AgentProvider["id"]) => {
    const state = await lookAgain(id);
    const connected = state === "connected" || state === "checking";
    if (connected && active()?.id === id) setActive(null);
    return connected;
  };

  const detail = (p: AgentProvider) => {
    const st = providerState(p);
    if (st === "connected") {
      const extra = props.noteFor?.(p);
      const base = p.account ? `${p.account}. ${capabilitiesSummary(p)}` : capabilitiesSummary(p);
      return extra ? `${base} ${extra}` : base;
    }
    if (st === "connect") {
      return p.reason ?? "Installed on this computer. Sign in with your account to use it.";
    }
    if (st === "setup_required") {
      return p.reason ?? `${p.name} is not installed yet.`;
    }
    return p.reason ?? `${p.name} is not available right now.`;
  };

  return (
    <div class="pr-list" data-compact={props.compact ? "" : undefined}>
      <Show when={providersError()}>
        {(err) => (
          <p class="pr-error" role="alert">
            {err()}
          </p>
        )}
      </Show>

      <Show
        when={providers()}
        fallback={
          <p class="pr-empty" role="status">
            Checking assistants on this computer…
          </p>
        }
      >
        {(list) => (
          <ul class="pr-rows" aria-label="AI assistants">
            {/* By name: a row keeps its sign-in while Nagi looks at them all again. */}
            <For each={list().map((one) => one.id)}>
              {(id) => {
                const p = () => list().find((one) => one.id === id) as AgentProvider;
                const st = () => providerState(p());
                const isUsual = () => st() === "connected" && usual() === p().id;
                const confirming = () => confirmInstall() === p().id;
                const running = () => active()?.id === p().id;

                return (
                  <li class="pr-row" data-provider={p().id} data-state={st()}>
                    <div class="pr-row-main">
                      <div class="pr-mark">
                        <ProviderMark id={p().id} />
                      </div>
                      <div class="pr-info">
                        <div class="pr-title">
                          <span class="pr-name">{accountName(p())}</span>
                          <span class="pr-badge" data-state={st()}>
                            <span class="pr-dot" aria-hidden="true" />
                            {stateLabel(st())}
                          </span>
                          <Show when={p().version}>
                            {(ver) => <span class="pr-ver">{ver()}</span>}
                          </Show>
                        </div>
                        <p class="pr-detail">{detail(p())}</p>
                      </div>
                      <div class="pr-actions">
                        <Show when={st() === "connected" && connected().length > 1}>
                          <Button
                            kind={isUsual() ? "plain" : "quiet"}
                            aria-pressed={isUsual()}
                            onClick={() => void setUsualProvider(p())}
                          >
                            {isUsual() ? "Default" : "Set as default"}
                          </Button>
                        </Show>
                        <Show when={st() === "connected" && connected().length === 1}>
                          <span class="pr-usual-tag">Default</span>
                        </Show>
                        <Show when={st() === "connect" && p().loginCommand}>
                          <Button
                            kind="primary"
                            disabled={running()}
                            onClick={() => startSetup(p(), "login")}
                          >
                            Connect
                          </Button>
                        </Show>
                        <Show when={st() === "setup_required" && p().installCommand}>
                          <Button
                            disabled={running()}
                            aria-expanded={confirming()}
                            onClick={() => setConfirmInstall(confirming() ? null : p().id)}
                          >
                            Install
                          </Button>
                        </Show>
                      </div>
                    </div>

                    <Show when={confirming() && p().installCommand}>
                      {(cmd) => (
                        <section class="pr-confirm" aria-label={`Install ${p().name}`}>
                          <p>
                            Nagi will run {p().name}'s official installer for your user account,
                            without administrator rights:
                          </p>
                          <code class="pr-cmd">{cmd()}</code>
                          <Show when={p().billingNote}>
                            {(note) => <p class="pr-bill">{note()}</p>}
                          </Show>
                          <div class="pr-confirm-buttons">
                            <Button kind="primary" onClick={() => startSetup(p(), "install")}>
                              Run installer
                            </Button>
                            <Button kind="quiet" onClick={() => setConfirmInstall(null)}>
                              Cancel
                            </Button>
                          </div>
                        </section>
                      )}
                    </Show>

                    <Show when={running() && active()}>
                      {(setup) => (
                        <Show
                          when={setup().action === "login"}
                          fallback={
                            <SetupTerminal
                              provider={p()}
                              onDone={(ok) => void installed(p().id, ok)}
                              onClose={() => setActive(null)}
                            />
                          }
                        >
                          <SignIn
                            provider={p()}
                            onDone={() => signedIn(p().id)}
                            onClose={() => setActive(null)}
                          />
                        </Show>
                      )}
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        )}
      </Show>

      <div class="pr-foot">
        <Show when={providers() && connected().length === 0}>
          <p class="pr-kind-note">
            No assistant is connected yet. Nagi still works as a full browser without one, and you
            can connect an assistant anytime in Settings.
          </p>
        </Show>
        <p class="pr-privacy-note">
          You sign in on each company's own page. Nagi never sees your password or reads that page,
          and uses the subscription you already have.
        </p>
        <div class="pr-foot-bar">
          <Button kind="quiet" disabled={providersLoading()} onClick={checkAgain}>
            {providersLoading() ? "Checking…" : "Check again"}
          </Button>
        </div>
      </div>
    </div>
  );
}
