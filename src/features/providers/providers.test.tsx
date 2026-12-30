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
      installCommand: "irm https://x.ai/cli/install.ps1 | iex",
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
    expect(screen.getByText("irm https://x.ai/cli/install.ps1 | iex")).toBeTruthy();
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

  const rowOf = (id: string) => document.querySelector(`[data-provider="${id}"]`) as HTMLElement;
  const over = (more: object) =>
    emit("provider-setup:exit", {
      ...{ sessionId: "sess-1", code: 0, ok: true, closed: false, said: "" },
      ...more,
    });
  const connect = async () => {
    render(() => <ProvidersList />);
    // The account is ChatGPT's, and Codex the program that signs in to it.
    await screen.findByText("ChatGPT");
    fireEvent.click(within(rowOf("codex")).getByRole("button", { name: "Connect" }));
    await screen.findByText("Opening the sign-in page of ChatGPT…");
    await waitFor(() => expect(calls.some((c) => c.command === "provider_setup_start")).toBe(true));
  };

  it("signs in in a window, says so in one line and connects by itself", async () => {
    await connect();
    await emit("provider-setup:page", { sessionId: "sess-1", shown: true, code: false });
    await screen.findByText(/in the window that opened. Nagi notices/);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the window" }));
    fireEvent.click(screen.getByRole("button", { name: "Use my browser instead" }));
    await screen.findByText(/in your browser. Nagi notices/);
    const pages = calls.filter((c) => c.command === "provider_setup_page").map((c) => c.args);
    expect(pages.map((p) => p.outside)).toEqual([false, true]);

    list = list.map((p) =>
      p.id === "codex"
        ? { ...p, available: true, state: "connected", account: "ChatGPT", reason: null }
        : p,
    );
    await over({});
    await waitFor(() => expect(within(rowOf("codex")).getByText("Connected")).toBeTruthy());
    const signing = () => screen.queryByRole("region", { name: "Sign in to ChatGPT" });
    await waitFor(() => expect(signing()).toBeNull());
    // Looking at them all again did not begin it a second time.
    expect(calls.filter((c) => c.command === "provider_setup_start")).toHaveLength(1);
    // Now two assistants are connected, so the user can choose the default one.
    fireEvent.click(within(rowOf("codex")).getByRole("button", { name: "Set as default" }));
    await waitFor(() => expect(saved.at(-1)?.ai.buildProvider).toBe("codex"));
    expect(within(rowOf("codex")).getByRole("button", { name: "Default" })).toBeTruthy();
  });

  it("offers to try again after the window was closed or the sign-in went wrong", async () => {
    await connect();
    await over({ ok: false, closed: true });
    await screen.findByText("The window was closed before the sign-in was finished.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Opening the sign-in page of ChatGPT…");
    expect(calls.filter((c) => c.command === "provider_setup_start")).toHaveLength(2);
    await over({ ok: false, code: 1, said: "The account has no access." });
    await screen.findByText("The sign-in to ChatGPT did not work.");
    expect(screen.getByText("The account has no access.")).toBeTruthy();
  });

  it("has a place for a code only when the page gives one", async () => {
    await connect();
    await emit("provider-setup:page", { sessionId: "sess-1", shown: true, code: true });
    const field = await screen.findByLabelText("If the page shows you a code, paste it here");
    fireEvent.input(field, { target: { value: " abc#1 " } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const written = calls.find((c) => c.command === "provider_setup_write");
    expect(written?.args.data).toBe("abc#1\r");
  });

  it("goes on to the sign-in by itself once it is installed", async () => {
    render(() => <ProvidersList />);
    await screen.findByText("Grok");
    fireEvent.click(within(rowOf("grok")).getByRole("button", { name: "Install" }));
    fireEvent.click(screen.getByRole("button", { name: "Run installer" }));
    await screen.findByText("Installing Grok. This can take a minute.");
    await waitFor(() => expect(calls.some((c) => c.command === "provider_setup_start")).toBe(true));
    list = list.map((p) =>
      p.id === "grok" ? { ...p, state: "connect", installed: true, reason: null } : p,
    );
    await over({});
    await screen.findByText("Opening the sign-in page of Grok…");
    const actions = () =>
      calls.filter((c) => c.command === "provider_setup_start").map((c) => c.args.action);
    await waitFor(() => expect(actions()).toEqual(["install", "login"]));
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
