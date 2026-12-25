// @vitest-environment jsdom
/** Where a reply belongs, while the text around it changes. */
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { askedAt, askedField, placeAsk, showAsks } from "./asked";

const open = (doc: string) => EditorState.create({ doc, extensions: askedField });

it("finds the passage of an old reply when it comes back, wherever that is", () => {
  // After a restart nobody knows where the passage was, and now it is not there.
  let state = open("First words.\n\nLast words.");
  state = state.update({ effects: showAsks.of([{ id: "a", original: "The passage." }]) }).state;
  expect(askedAt(state, "a")?.found).toBe(false);
  state = state.update({ changes: { from: 0, insert: "The passage.\n\n" } }).state;
  expect(askedAt(state, "a")).toMatchObject({ found: true, from: 0, to: 12 });
});

it("does not take the same words somewhere else for the passage that was deleted", () => {
  let state = open("The passage. Then.\n\nThe passage.");
  const place = placeAsk.of({ id: "a", original: "The passage.", from: 0, to: 12 });
  state = state.update({ effects: place }).state;
  state = state.update({ changes: { from: 0, to: 12 } }).state;
  expect(askedAt(state, "a")?.found).toBe(false);
});
