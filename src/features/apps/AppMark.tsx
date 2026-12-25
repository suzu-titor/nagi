import { Match, Switch } from "solid-js";
import type { SideApp } from "../../lib/prefs/apps";
import { MARKS } from "./marks";
import { letter } from "./model";

/** A known service's mark in one ink, the site's own icon, or its first letter. */
export function AppMark(props: {
  app: Pick<SideApp, "known" | "title" | "icon">;
  /** In CSS pixels. */
  size?: number;
}) {
  const size = () => props.size ?? 20;
  return (
    <span
      class="ap-mark"
      style={{ width: `${size()}px`, height: `${size()}px` }}
      aria-hidden="true"
    >
      <Switch
        fallback={
          <span class="ap-letter" style={{ "font-size": `${Math.round(size() * 0.7)}px` }}>
            {letter(props.app.title)}
          </span>
        }
      >
        <Match when={props.app.known && MARKS[props.app.known]}>
          {(path) => (
            <svg
              width={size()}
              height={size()}
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d={path()} />
            </svg>
          )}
        </Match>
        <Match when={props.app.icon}>{(src) => <img src={src()} alt="" draggable={false} />}</Match>
      </Switch>
    </span>
  );
}
