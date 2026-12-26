/** Where the lights of a project came to rest, so that the map is found as it was left. */
import type { Graph } from "./graph";
import { createLayout, type Layout, type Places } from "./layout";

let kept: { project: string; places: Places } | null = null;

export function layoutFor(project: string, graph: Graph, wide: number): Layout {
  return createLayout(graph, wide, kept?.project === project ? kept.places : undefined);
}

/** A map that is left while it moves is laid out anew the next time. */
export function keepPlaces(project: string, graph: Graph, layout: Layout): void {
  if (!layout.settled()) return;
  const at = (i: number) => [layout.x[i] as number, layout.y[i] as number] as const;
  kept = { project, places: new Map(graph.lights.map((light, i) => [light.id, at(i)])) };
}
