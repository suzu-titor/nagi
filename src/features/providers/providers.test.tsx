// @vitest-environment jsdom
/** Shared assistant connection list: states, command preview, embedded setup, and usual choice. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setSettings } from "../../lib/app-state";
import type { AgentProvider, Settings } from "../../lib/contracts";
import { normalizeSettings } from "../../lib/settings";
import { ProvidersList, setProviders } from "./index";
import { followProviders } from "./state";

const base = (patch: Partial<AgentProvider>): AgentProvider => ({
  id: "claude",
  name: "Claude Code",
  available: false,
  version: null,
  reason: null,
  readingReason: null,
  helpersReason: null,
  asksEdits: true,
  efforts: [],
  models: [],
  ...patch,
});

let list: AgentProvider[] = [];
let calls: { command: string; args: Record<string, unknown> }[] = [];
let saved: Settings[] = [];

beforeEach(() => {
  calls = [];
  saved = [];
  setProviders(null);
  setSettings(normalizeSettings({}));
  list = [
    base({
      id: "claude",
      name: "Claude Code",
      available: true,
      version: "2.1.0",
      state: "connected",
      account: "alex@example.org, Claude Pro",
      installed: true,
      loginCommand: "claude auth login",
      installCommand: "irm https://claude.ai/install.ps1 | iex",
    }),
    base({
      id: "codex",
      name: "Codex",
      available: false,
      version: "0.180.0",
      state: "connect",
      installed: true,
      reason: "Codex is installed, but not signed in yet.",
      readingReason: "Codex is only used to build.",
      loginCommand: "codex login",
      installCommand: "npm install -g @openai/codex",
    }),
    base({
      id: "grok",
      name: "Grok",
      available: false,
      state: "setup_required",
      installed: false,
      reason: "Grok is not installed on this computer.",
      installCommand: "npm install -g @xai-org/grok-cli",
      loginCommand: "grok login",
      billingNote: "Separate API keys are billed by xAI.",
    }),
    base({
      id: "gemini",
      name: "Gemini",
      available: false,
      state: "unavailable",
      installed: true,
      reason: "Gemini did not respond in time.",
    }),
  ];
  mockIPC(
    (command, args) => {
      calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
      if (command === "agent_providers") return list;
      if (command === "settings_save") {
        saved.push((args as { settings: Settings }).settings);
        return null;
      }
      if (command === "provider_setup_start") {
        return { sessionId: "sess-1", command: "codex login" };
      }
      return null;
    },
    { shouldMockEvents: true },
  );
});

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r));
  clearMocks();
  setProviders(null);
  setSettings(null);
});

describe("ProvidersList", () => {
  it("shows every connection state, account info, and command preview before install", async () => {
    render(() => <ProvidersList />);
    await screen.findByText("alex@example.org, Claude Pro", { exact: false });
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("Setup required")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Gemini did not respond in time.")).toBeTruthy();

    // Clicking Install shows the official command first without running it immediately.
    const grokRow = document.querySelector('[data-provider="grok"]') as HTMLElement;
    fireEvent.click(within(grokRow).getByRole("button", { name: "Install" }));
    expect(screen.getByText("npm install -g @xai-org/grok-cli")).toBeTruthy();
    expect(screen.getByText(/without administrator rights/i)).toBeTruthy();
    expect(calls.filter((c) => c.command === "provider_setup_start")).toHaveLength(0);
  });

  it("shows one that takes long as checking, and what it said when it has answered", async () => {
    const answered = list;
    list = list.map((p) =>
      p.id === "gemini" ? { ...p, state: "checking", reason: "Gemini has not answered yet." } : p,
    );
    const stop = await followProviders();
    render(() => <ProvidersList />);
    expect(await screen.findByText("Checking")).toBeTruthy();
    list = answered.map((p) =>
      p.id === "gemini" ? { ...p, available: true, state: "connected", reason: null } : p,
    );
    await emit("agent:providers", null);
    await waitFor(() => expect(screen.getAllByText("Connected")).toHaveLength(2));
    expect(screen.queryByText("Checking")).toBeNull();
    stop();
  });

  it("runs official sign-in inside the terminal view and re-probes on completion", async () => {
    render(() => <ProvidersList />);
    const codexRow = (await screen.findByText("Codex")).closest("li") as HTMLElement;
    fireEvent.click(within(codexRow).getByRole("button", { name: "Connect" }));

    await screen.findByText("codex login");
    await emit("provider-setup:url", {
      sessionId: "sess-1",
      url: "https://auth.openai.com/authorize",
    });
    expect(await screen.findByRole("button", { name: "Open sign-in page" })).toBeTruthy();

    // Simulate the CLI completing sign-in and status now reporting Connected.
    list = list.map((p) =>
      p.id === "codex"
        ? { ...p, available: true, state: "connected", account: "ChatGPT", reason: null }
        : p,
    );
    await emit("provider-setup:exit", { sessionId: "sess-1", code: 0, ok: true });

    await waitFor(() => {
      const updated = document.querySelector('[data-provider="codex"]') as HTMLElement;
      expect(within(updated).getByText("Connected")).toBeTruthy();
    });
    // Now two assistants are connected, so the user can choose the default one.
    const codexUpdated = document.querySelector('[data-provider="codex"]') as HTMLElement;
    fireEvent.click(within(codexUpdated).getByRole("button", { name: "Set as default" }));
    await waitFor(() => expect(saved.at(-1)?.ai.buildProvider).toBe("codex"));
    expect(within(codexUpdated).getByRole("button", { name: "Default" })).toBeTruthy();
  });

  it("says kindly that Nagi works as a full browser when no assistant is connected", async () => {
    list = [
      base({
        id: "claude",
        name: "Claude Code",
        state: "setup_required",
        installed: false,
        installCommand: "irm https://claude.ai/install.ps1 | iex",
      }),
    ];
    render(() => <ProvidersList />);
    await screen.findByText(/works as a full browser without one/i);
  });
});
