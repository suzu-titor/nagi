/**
 * A site asking to use something, dropped from the address field. Only the page on screen is
 * answered here. A question nobody answers is refused by the core after a minute.
 */
import { createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { previewTabId, session, workspace } from "../../lib/app-state";
import type { PermissionRequest } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import { Button, holdOverlay, leave } from "../../ui";
import { attempt } from "../shell/data";
import { siteName } from "../shell/sites";
import { PERMISSIONS } from "./permission-words";
import "./settings.css";

/** A click meant for the page a moment before must not be taken as a yes. */
const GUARD = 600;

const [asked, setAsked] = createSignal<PermissionRequest[]>([]);
const drop = (requestId: string) => setAsked((all) => all.filter((r) => r.requestId !== requestId));

/** Follows what sites ask for as long as the app is on screen. Returns how to stop. */
export function followPermissions(): () => void {
  const stops = [
    on("site:permission", (request) => {
      drop(request.requestId);
      setAsked((all) => [...all, request]);
    }),
    on("site:permission_closed", ({ requestId }) => drop(requestId)),
  ];
  return () => {
    for (const stop of stops) void stop.then((off) => off());
  };
}

const onScreen = (tabId: string) =>
  workspace() !== null && [session.activeTabId, session.splitTabId, previewTabId()].includes(tabId);

function Card(props: { request: PermissionRequest }) {
  holdOverlay();
  const id = createUniqueId();
  const [remember, setRemember] = createSignal(true);
  const [ready, setReady] = createSignal(false);
  const [spot, setSpot] = createSignal<{ x: number; y: number }>();
  let root!: HTMLDivElement;
  onCleanup(() => leave(root, { opacity: 0, scale: "0.97" }, { overlay: true }));

  const place = () => {
    const field = document.querySelector(".sh-address")?.getBoundingClientRect();
    // Tabs along the top lie between the address and the page.
    const strip = document.querySelector(".sh-strip")?.getBoundingClientRect();
    const width = root.offsetWidth;
    const x = (field?.width ? field.left + field.right : innerWidth) / 2 - width / 2;
    setSpot({
      x: Math.max(8, Math.min(x, innerWidth - width - 8)),
      y: field?.width ? Math.max(field.bottom, strip?.bottom ?? 0) + 8 : 56,
    });
  };
  onMount(() => {
    place();
    addEventListener("resize", place);
    const timer = setTimeout(() => setReady(true), GUARD);
    onCleanup(() => {
      removeEventListener("resize", place);
      clearTimeout(timer);
    });
  });

  const answer = (allow: boolean, keep: boolean) => {
    const { requestId, tabId } = props.request;
    drop(requestId);
    void attempt("Couldn't answer the site", async () => {
      await call("permission_respond", { requestId, allow, remember: keep });
      await call("browser_focus", { id: tabId }).catch(() => {});
    });
  };

  return (
    <div
      ref={root}
      class="se-ask"
      role="alertdialog"
      aria-labelledby={id}
      data-region="permission"
      style={{ left: `${spot()?.x ?? 0}px`, top: `${spot()?.y ?? 0}px` }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        answer(false, false);
      }}
    >
      <p id={id}>
        <strong>{siteName(props.request.origin)}</strong> wants to{" "}
        {PERMISSIONS[props.request.kind].asks}.
      </p>
      <label class="se-check">
        <input
          type="checkbox"
          checked={remember()}
          onChange={(e) => setRemember(e.currentTarget.checked)}
        />
        <span>Remember for this site</span>
      </label>
      <div class="se-ask-buttons">
        <Button onClick={() => answer(false, remember())}>Block</Button>
        <Button disabled={!ready()} onClick={() => answer(true, remember())}>
          Allow
        </Button>
      </div>
    </div>
  );
}

export function PermissionPrompt() {
  const next = () => asked().find((r) => onScreen(r.tabId));
  return (
    // The wrapper gives the card an offset parent, so F6 can find it.
    <div class="se-ask-layer">
      <Show when={next()} keyed>
        {(request) => <Card request={request} />}
      </Show>
    </div>
  );
}
