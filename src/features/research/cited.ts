/** Shows a cited passage in the text that Research kept, where there is one. */
import { session, workspace } from "../../lib/app-state";
import type { Place, ResearchSource } from "../../lib/commands/research";
import { call } from "../../lib/ipc";
import { onRevealKept } from "../conversation";
import { findWords } from "./passages";
import { openResearch, openSource } from "./place";
import { loaded, loadSources, sourceOf, sources, textOf } from "./state";

const KEPT = /^nagi:source\/([\w-]{1,80})$/;

/** A page may cite a source of another research of this project. */
async function findAnywhere(id: string): Promise<ResearchSource | undefined> {
  const known = sourceOf(id);
  const workspaceId = workspace()?.id;
  if (known || !workspaceId) return known;
  for (const { id: researchId } of await call("research_list", { workspaceId })) {
    const list = await call("research_source_list", { workspaceId, researchId });
    const found = list.find((s) => s.id === id);
    if (found) return found;
  }
  return undefined;
}

async function show(source: ResearchSource, place: Place | null): Promise<void> {
  if (session.research.id !== source.researchId) {
    await openResearch(source.researchId, { view: "reader", sourceId: source.id });
  }
  if (loaded() !== source.researchId) await loadSources(source.researchId);
  openSource(source.id, place && { place });
}

export function showCitedInResearch(): void {
  onRevealKept(async ({ url, text }) => {
    const id = KEPT.exec(url)?.[1];
    if (id) {
      const source = await findAnywhere(id);
      if (!source) return "failed";
      const place = findWords(await textOf(source.id), text);
      await show(source, place);
      return place || !text ? "shown" : "changed";
    }
    // On a page the page itself is nearer than the text that was kept of it.
    const { id: here, view } = session.research;
    if (session.layout !== "research" || !here || view === "page" || loaded() !== here) return null;
    for (const source of sources.filter((s) => s.url === url && s.characters > 0)) {
      const place = findWords(await textOf(source.id), text);
      if (!place) continue;
      await show(source, place);
      return "shown";
    }
    return null;
  });
}
