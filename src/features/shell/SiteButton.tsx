import { createEffect, createSignal, For, type JSX, Show } from "solid-js";
import { runtime } from "../../lib/app-state";
import type { SitePermission } from "../../lib/commands/system";
import type { Tab } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { isWindows } from "../../lib/platform";
import { Button, Popover } from "../../ui";
import { PERMISSIONS } from "../settings/permission-words";
import { attempt } from "./data";
import { siteName } from "./sites";

/** Nobody else can read it, everybody on the way can, or it never leaves this computer. */
type Connection = "safe" | "open" | "here";

const NAME: Record<Connection, string> = {
  safe: "The connection is private",
  open: "Not secure",
  here: "On this computer",
};
const ABOUT: Record<Connection, string> = {
  safe: "Only this site can read what you send it.",
  open: "Others on the way can read and change what you send. Leave out passwords and card numbers.",
  here: "This page comes from a program that runs here, and nothing of it goes over the internet.",
};

/** The mark at the start of the address, and what there is to know about the site behind it. */
export function SiteButton(props: {
  tab: Tab | undefined;
  url: string;
  connection: Connection;
  children: JSX.Element;
}) {
  let anchor!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  createEffect((before) => {
    if (before !== undefined && before !== props.tab?.id) setOpen(false);
    return props.tab?.id;
  });
  return (
    <>
      <button
        ref={anchor}
        type="button"
        class="sh-site"
        aria-label={`${NAME[props.connection]}. About ${siteName(props.url)}`}
        title={NAME[props.connection]}
        aria-haspopup="dialog"
        aria-expanded={open()}
        onClick={() => setOpen((v) => !v)}
      >
        {props.children}
      </button>
      <Show when={open() && props.tab}>
        {(tab) => (
          <Popover
            anchor={anchor}
            align="start"
            label="About this site"
            onClose={() => setOpen(false)}
          >
            <Site id={tab().id} url={props.url} connection={props.connection} />
          </Popover>
        )}
      </Show>
    </>
  );
}

function Site(props: { id: string; url: string; connection: Connection }) {
  const [granted, setGranted] = createSignal<SitePermission[]>([]);
  const [cookies, setCookies] = createSignal<number>();
  const [cleared, setCleared] = createSignal(false);
  const origin = () => new URL(props.url).origin;

  const loadGranted = async () => {
    const all = await call("permissions_list").catch(() => []);
    setGranted(all.filter((p) => p.origin === origin()));
  };
  const loadKept = async () => {
    const kept = await call("browser_site", { id: props.id }).catch(() => undefined);
    setCookies(kept?.cookies);
  };
  createEffect(() => {
    origin();
    void loadGranted();
    void loadKept();
  });

  const change = (one: SitePermission, state: "allow" | "deny" | "default") =>
    void attempt("Couldn't change that permission", async () => {
      await call("permissions_set", { origin: one.origin, kind: one.kind, state });
      await loadGranted();
    });
  const clear = () =>
    void attempt("Couldn't clear this site's data", async () => {
      await call("browser_clear_site", { id: props.id });
      setCleared(true);
      setCookies(0);
    });

  return (
    <div class="si">
      <h2>{siteName(props.url)}</h2>
      <p class="si-line">
        <strong>{NAME[props.connection]}.</strong>{" "}
        {runtime[props.id]?.unverified
          ? "You opened it although its certificate could not be verified. Someone else could be reading or changing it."
          : ABOUT[props.connection]}
      </p>
      <Show when={granted().length > 0}>
        <ul class="si-may">
          <For each={granted()}>
            {(one) => (
              <li>
                <span>{PERMISSIONS[one.kind].name}</span>
                <select
                  class="ui-select"
                  aria-label={PERMISSIONS[one.kind].name}
                  onChange={(e) => change(one, e.currentTarget.value as "allow")}
                >
                  <option value="allow" selected={one.state === "allow"}>
                    Allow
                  </option>
                  <option value="deny" selected={one.state === "deny"}>
                    Block
                  </option>
                  <option value="default">Ask next time</option>
                </select>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={isWindows()}>
        <div class="si-kept">
          <p>
            <Show when={!cleared()} fallback="Everything it kept here is gone.">
              {kept(cookies())}
              <small>Clearing signs you out of this site.</small>
            </Show>
          </p>
          <Show when={!cleared()}>
            <Button onClick={clear}>Clear its data</Button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

const kept = (cookies: number | undefined) =>
  !cookies
    ? "No cookies from this site"
    : `${cookies} ${cookies === 1 ? "cookie" : "cookies"} on this computer`;
