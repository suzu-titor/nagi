// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspace, setWorkspaces } from "../../lib/app-state";
import type { ToolPlan, ToolServer } from "../../lib/commands/tools";
import type { Workspace } from "../../lib/contracts";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let list: ToolServer[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "tools_list") return structuredClone(list);
    if (command === "tools_save") {
      const plan = args.plan as ToolPlan;
      return {
        ...server({}),
        ...plan,
        id: plan.id ?? "new",
        names: plan.values.map((v) => v.name),
      };
    }
    if (command === "tools_use") {
      return { ...list[0], projects: { [args.workspaceId as string]: args.on } };
    }
    if (command === "tools_test") {
      if (args.id === "new") return ["look", "go"];
      throw { code: "unavailable", message: "It did not answer in time." };
    }
    return [];
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { lineOf, nameFor, pasted, read, words } from "./line";
import { setEditing } from "./state";
import { ToolSettings } from "./ToolSettings";

const project = { id: "p", name: "Tide tables", path: "C:\\tides", trusted: true } as Workspace;
const server = (patch: Partial<ToolServer>): ToolServer => ({
  ...{ id: "s", name: "tide", command: "npx", url: null, args: ["-y", "tide"] },
  ...{ names: ["KEY"], everywhere: true, projects: {} },
  ...patch,
});
const sent = (command: string) => calls.filter((c) => c.command === command).map((c) => c.args);

beforeEach(() => {
  calls.length = 0;
  list = [];
  setWorkspaces([project]);
  setWorkspace(project);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  setEditing(null);
  cleanup();
});

describe("what is typed or pasted", () => {
  it("is taken apart like a command line, and put together again", () => {
    expect(words(`"C:\\Program Files\\a.exe" --at 'my place' --k=v`)).toEqual([
      "C:\\Program Files\\a.exe",
      "--at",
      "my place",
      "--k=v",
    ]);
    for (const line of [
      `"C:\\My Tools\\a.exe" -x "one two"`,
      "npx -y tide",
      "https://a.test/mcp",
    ]) {
      expect(lineOf(read(line))).toBe(line);
    }
  });

  it("gets a short name from where it comes from", () => {
    expect(nameFor("npx -y @modelcontextprotocol/server-filesystem C:\\tides")).toBe("filesystem");
    expect(nameFor("uvx mcp-server-git@1.2")).toBe("git");
    expect(nameFor("C:\\Tools\\tide.exe --fast")).toBe("tide");
    expect(nameFor("https://mcp.example.com/v1")).toBe("example");
    expect(nameFor("http://127.0.0.1:80/mcp")).toBe("local");
    expect(nameFor("")).toBe("");
  });

  it("can be the JSON of its instructions, whole or a piece of it", () => {
    const one = { command: "npx", args: ["-y", "tide"], env: { KEY: "<your key>", AT: "sea" } };
    const wanted = {
      ...{ name: "tide", line: "npx -y tide", others: 0 },
      values: [
        { name: "KEY", value: "" },
        { name: "AT", value: "sea" },
      ],
    };
    expect(pasted(JSON.stringify({ mcpServers: { tide: one } }))).toEqual(wanted);
    expect(pasted(JSON.stringify({ servers: { tide: one, b: one } }))?.others).toBe(1);
    expect(pasted(`"tide": ${JSON.stringify(one)},`)).toEqual(wanted);
    expect(pasted(JSON.stringify(one))?.name).toBe("tide");
    const web = { type: "http", url: "https://a.example.com/mcp", headers: { A: "b" } };
    expect(pasted(JSON.stringify({ web }))).toMatchObject({
      line: "https://a.example.com/mcp",
      values: [{ name: "A", value: "b" }],
    });
    for (const text of ["npx tide", "{", '{"a": 1}', '"C:\\a b.exe" x']) {
      expect(pasted(text)).toBeNull();
    }
  });
});

describe("the page", () => {
  it("adds one from pasted JSON and tests it at once", async () => {
    render(() => <ToolSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const text = JSON.stringify({ mcpServers: { tide: { command: "npx", env: { KEY: "" } } } });
    fireEvent.input(screen.getByLabelText("Command or address"), { target: { value: text } });
    const add = screen.getByRole("button", { name: "Add and test" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    screen.getByText("KEY still needs its value.");
    fireEvent.input(screen.getByLabelText("Value of KEY"), { target: { value: "s3cret" } });
    fireEvent.change(screen.getByLabelText("Used in"), { target: { selectedIndex: 1 } });
    fireEvent.click(add);
    await screen.findByText("It works, with 2 tools");
    expect(sent("tools_save")[0]?.plan).toEqual({
      ...{ id: null, name: "tide", command: "npx", url: null, args: [], onlyIn: "p" },
      values: [{ name: "KEY", value: "s3cret" }],
    });
    expect(document.body.textContent).not.toContain("s3cret");
  });

  it("keeps a value that is not typed again", async () => {
    list = [server({})];
    render(() => <ToolSettings />);
    await screen.findByText("npx -y tide");
    setEditing(list[0] as ToolServer);
    fireEvent.click(await screen.findByRole("button", { name: "Save and test" }));
    await waitFor(() => expect(sent("tools_save")).toHaveLength(1));
    expect(sent("tools_save")[0]?.plan).toMatchObject({
      ...{ id: "s", values: [{ name: "KEY", value: null }] },
    });
    await screen.findByText("It did not answer in time.");
  });

  it("switches one off for this project alone", async () => {
    list = [server({})];
    render(() => <ToolSettings />);
    const on = (await screen.findByRole("switch")) as HTMLInputElement;
    expect(on.checked).toBe(true);
    fireEvent.click(on);
    await waitFor(() => {
      expect((screen.getByRole("switch") as HTMLInputElement).checked).toBe(false);
    });
    expect(sent("tools_use")).toEqual([{ id: "s", workspaceId: "p", on: false }]);
  });
});
