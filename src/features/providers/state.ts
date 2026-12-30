/**
 * Shared assistant connection state. Read by Welcome, Settings, Ask, Research,
 * and Build so every space sees the same provider readiness and usual choice.
 */
import { createSignal } from "solid-js";
import { setSettings, settings } from "../../lib/app-state";
import type { AgentProvider, ProviderConnectionState } from "../../lib/contracts";
import { AppError, call, on } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";

export const [providers, setProviders] = createSignal<AgentProvider[] | null>(null);
export const [providersLoading, setProvidersLoading] = createSignal(false);
export const [providersError, setProvidersError] = createSignal<string | null>(null);

const LOOK_WITHIN = 20_000;
/** A look that never ends would keep every message waiting. */
function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => {
    const why = "Finding your assistants took too long. Try again.";
    timer = setTimeout(() => fail(new AppError("timeout", why)), LOOK_WITHIN);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

let inflight: Promise<AgentProvider[]> | null = null;

/** Probes installed assistants through their own official CLI status commands. */
export async function loadProviders(anew = false): Promise<AgentProvider[]> {
  if (anew) await inflight?.catch(() => {});
  if (inflight) return inflight;
  setProvidersLoading(true);
  setProvidersError(null);
  const work = inTime(call("agent_providers", anew ? { anew } : undefined))
    .then((list) => {
      setProviders(list);
      return list;
    })
    .catch((cause) => {
      const msg =
        cause instanceof AppError
          ? cause.message
          : "Couldn't check your assistants right now. Try again.";
      setProvidersError(msg);
      throw cause;
    })
    .finally(() => {
      setProvidersLoading(false);
      if (inflight === work) inflight = null;
    });
  inflight = work;
  return work;
}

/** The core answers with what it knew of slow assistants, and says when that has changed. */
export const followProviders = () =>
  on("agent:providers", async () => {
    // A look that is under way may have begun before the news.
    await inflight?.catch(() => {});
    await loadProviders().catch(() => {});
  });

/** Normalized connection state, compatible with older test doubles that omit `state`. */
export function providerState(provider: AgentProvider): ProviderConnectionState {
  if (provider.state) return provider.state;
  return provider.available ? "connected" : "unavailable";
}

export function connectedProviders(): AgentProvider[] {
  return (providers() ?? []).filter((p) => providerState(p) === "connected");
}

/** The assistant chosen as the usual default, or the first connected one if none is pinned. */
export function usualProviderId(): AgentProvider["id"] | null {
  const ai = settings()?.ai ?? AI;
  const connected = connectedProviders();
  const chosen = ai.buildProvider ?? ai.askProvider;
  if (chosen && connected.some((p) => p.id === chosen)) {
    return chosen as AgentProvider["id"];
  }
  return connected[0]?.id ?? null;
}

/** Sets the usual assistant for builds and, where supported, for questions. */
export async function setUsualProvider(provider: AgentProvider): Promise<void> {
  const patch: {
    buildProvider: string;
    buildModel: null;
    askProvider?: string;
    askModel?: null;
  } = {
    buildProvider: provider.id,
    buildModel: null,
  };
  if (provider.readingReason === null) {
    patch.askProvider = provider.id;
    patch.askModel = null;
  }
  const current = settings();
  if (!current) return;
  const next = { ...current, ai: { ...current.ai, ...patch } };
  setSettings(next);
  try {
    await call("settings_save", { settings: next });
  } catch (cause) {
    if (settings() === next) setSettings(current);
    throw cause;
  }
}

/** Friendly label for the status pill shown beside each assistant. */
export function stateLabel(state: ProviderConnectionState): string {
  switch (state) {
    case "connected":
      return "Connected";
    case "checking":
      return "Checking";
    case "connect":
      return "Not signed in";
    case "setup_required":
      return "Setup required";
    case "unavailable":
      return "Unavailable";
  }
}

/** Short human description of what an assistant can do once connected. */
export function capabilitiesSummary(provider: AgentProvider): string {
  if (provider.id === "kimi") {
    return provider.reason ?? "Not supported in Nagi yet.";
  }
  const canAsk = provider.readingReason === null;
  const canHelp = provider.helpersReason === null;
  if (canAsk && canHelp) return "Ask, Research, Build and helpers.";
  if (canAsk) return "Ask, Research and Build.";
  return "Build in projects. Use Claude Code or Grok for Ask and Research.";
}
