/** Messages put aside with Ctrl+S, for another moment. They belong to the project. */
import { saveSession, session, setSession } from "../../lib/app-state";
import type { AsideMessage } from "../../lib/contracts";
import { MAX_ASIDE } from "../../lib/session";
import { showToast } from "../../ui";
import { draft, patchDraft, setNotice } from "./state";

export const aside = () => session.aside;

/** All of them are saved together with where the person is, so they can't grow without end. */
const MAX_CHARS = 2_000_000;

export function putAside(): boolean {
  const { text, attachments } = draft();
  if (!text.trim() && !attachments.length) return false;
  const kept: AsideMessage = structuredClone({
    ...{ id: crypto.randomUUID(), at: Date.now(), text },
    attachments: JSON.parse(JSON.stringify(attachments)),
  });
  const next = [kept, ...session.aside];
  if (next.length > MAX_ASIDE || JSON.stringify(next).length > MAX_CHARS) {
    setNotice("There is no room to put this aside. Bring back or delete an older message first.");
    return false;
  }
  setSession("aside", next);
  saveSession();
  patchDraft({ text: "", attachments: [] });
  showToast("Put aside. Ctrl+S in an empty box brings it back.");
  return true;
}

export function dropAside(id: string): void {
  setSession("aside", (all) => all.filter((m) => m.id !== id));
  saveSession();
}

/** Back into the box, in front of what may stand there. */
export function bringBack(id: string): void {
  const kept = session.aside.find((m) => m.id === id);
  if (!kept) return;
  const now = draft();
  const known = new Set(now.attachments.map((a) => `${a.kind}:${a.id}`));
  const back = JSON.parse(JSON.stringify(kept)) as AsideMessage;
  patchDraft({
    text: [back.text, now.text].filter((t) => t.trim()).join("\n"),
    attachments: [
      ...back.attachments.filter((a) => !known.has(`${a.kind}:${a.id}`)),
      ...now.attachments,
    ],
  });
  dropAside(id);
}
