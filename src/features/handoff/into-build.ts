/** Puts the page next to Build into the message that is being written there. Nothing is sent. */
import { runtime, tabs, workspace } from "../../lib/app-state";
import type { PageCapture } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { type PageQuestion, problemWith, REQUEST, reader, waysOn } from "../conversation/read";
import { filesOf } from "./service";

const nameOf = (tabId: string) =>
  runtime[tabId]?.title || tabs.find((t) => t.id === tabId)?.title || "This page";

const asItem = (capture: PageCapture) =>
  ({
    kind: capture.scope,
    id: capture.id,
    title: capture.source.title.trim() || capture.source.url,
    label: "S1",
    source: capture.source,
    tabId: capture.tabId,
    blocks: capture.blocks,
    omitted: capture.omitted,
  }) as const;

/** With words selected they go along, and else the whole page. */
export async function pageIntoBuild(tabId: string, what: PageQuestion = "ask"): Promise<void> {
  const again = () => void pageIntoBuild(tabId, what);
  const read = reader();
  const here = read.from ?? workspace();
  if (!here) return;
  try {
    const selected = await read.take(tabId, "selection").catch(() => null);
    if (!selected && what === "explain") {
      return void showToast("Nothing is selected on the page", {
        action: { label: "Try again", run: again },
      });
    }
    const capture = selected ?? (await read.take(tabId, "page"));
    if (!capture) return;
    const passage = capture.scope === "selection";
    const asked = {
      ask: "",
      explain: REQUEST.explain,
      summarize: REQUEST[passage ? "passage" : "page"],
    };
    const attachments = filesOf([asItem(capture)]);
    const { title, url } = capture.source;
    const named = `${JSON.stringify(title.trim() || url)} <${url}>`;
    const file = attachments[0]?.name;
    const from = passage
      ? `The passage I mean is in ${file}. It is from ${named}.`
      : `The page I mean is ${named}. Its text is in ${file}.`;
    const message = [asked[what], from].filter(Boolean).join("\n\n");
    const draft = { message, attachments };
    await call("t3_go", { workspaceId: here.id, here: true, draft });
    await call("t3_focus").catch(() => {});
  } catch (cause) {
    const problem = problemWith(tabId, cause);
    const [way] = waysOn(tabId, problem, again, again);
    showToast(`${nameOf(tabId)} ${problem.why}`, way && { action: way });
  }
}
