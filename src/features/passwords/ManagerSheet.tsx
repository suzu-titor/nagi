import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import type { Sheet } from "../../lib/commands/system";
import { call, on } from "../../lib/ipc";
import { Popover } from "../../ui";
import { curveOf, roundPage } from "../browser/corners";
import { KeeperMark } from "./KeeperMark";
import { closeManager, managerAnchor, managerName } from "./manager";

/** The password manager's own page, in a sheet under its button like any menu of the bar. */
export function ManagerSheet() {
  return (
    <Show when={managerAnchor()} keyed>
      {(anchor) => (
        <Popover
          anchor={anchor}
          label={managerName() ?? "Password manager"}
          size="page"
          onClose={() => void closeManager()}
        >
          <ManagerPage />
        </Popover>
      )}
    </Show>
  );
}

/** Counts the sheets, as a page may arrive when its own is gone and the next one is open. */
let latest = 0;

function ManagerPage() {
  latest += 1;
  const turn = latest;
  let room!: HTMLDivElement;
  const [failure, setFailure] = createSignal<string>();
  let gone = false;
  let page: string | undefined;

  /**
   * From one pixel of the screen to another, as the sheet itself is painted. Where it comes to
   * rest is known before it has finished arriving, so the page can start at once.
   */
  const place = () => {
    const sheet = room.offsetParent as HTMLElement | null;
    const left = (Number.parseFloat(sheet?.style.left ?? "") || 0) + room.offsetLeft;
    const top = (Number.parseFloat(sheet?.style.top ?? "") || 0) + room.offsetTop;
    const at = (n: number) => Math.round(n * devicePixelRatio);
    const [x, y] = [at(left), at(top)];
    return {
      x,
      y,
      width: at(left + room.offsetWidth) - x,
      height: at(top + room.offsetHeight) - y,
    };
  };
  const corners = (): Sheet => {
    const style = getComputedStyle(room);
    const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
    const around = getComputedStyle(document.documentElement);
    return {
      radii: [radius, radius, radius, radius],
      scale: devicePixelRatio,
      exponent: curveOf(style),
      color: around.getPropertyValue("--sheet").trim(),
    };
  };
  const follow = async () => {
    if (!page || gone) return;
    await call("passwords_place", { place: place() }).catch(() => {});
    if (page && !gone) await roundPage(page, corners());
  };

  onMount(() => {
    void (async () => {
      // The sheet finds its own place when it is mounted, a moment after what is in it.
      await Promise.resolve();
      if (gone) return;
      try {
        page = await call("passwords_open", { place: place() });
        // Unless the next sheet has the place by now.
        if (gone && turn === latest) await call("passwords_close");
        else if (gone) page = undefined;
        else await roundPage(page, corners());
      } catch (e) {
        if (!gone) setFailure(e instanceof Error ? e.message : String(e));
      }
    })();
    const told = on("passwords:close", () => void closeManager());
    const resized = () => void requestAnimationFrame(() => void follow());
    addEventListener("resize", resized);
    onCleanup(() => {
      gone = true;
      removeEventListener("resize", resized);
      void told.then((off) => off());
      if (page) void roundPage(page, null);
      // Also when the sheet went for another reason, such as another manager being chosen.
      void call("passwords_close").catch(() => {});
    });
  });

  return (
    <div class="pw-room" ref={room} data-failed={failure() ? "" : undefined}>
      <KeeperMark keeper={settings()?.privacy.passwords ?? "none"} size={28} />
      <Show when={failure()}>{(why) => <p role="alert">{why()}</p>}</Show>
    </div>
  );
}
