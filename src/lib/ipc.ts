import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AppErrorShape, Commands, Events } from "./contracts";

export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

type Args<K extends keyof Commands> = Commands[K][0] extends undefined
  ? []
  : [args: Commands[K][0]];

let heard: (command: keyof Commands) => void = () => {};
/** Hears of every command that went well. For keeping Nagi's windows in step. */
export const onCall = (hear: typeof heard): void => {
  heard = hear;
};

/** The only way UI code talks to the native core. */
export async function call<K extends keyof Commands>(
  command: K,
  ...args: Args<K>
): Promise<Commands[K][1]> {
  try {
    const given = args[0] as Record<string, unknown> | undefined;
    const result = await invoke<Commands[K][1]>(command, given);
    heard(command);
    return result;
  } catch (cause) {
    const e = cause as Partial<AppErrorShape> | string;
    if (typeof e === "object" && e !== null && typeof e.code === "string") {
      throw new AppError(e.code, e.message ?? e.code);
    }
    throw new AppError("internal", String(cause));
  }
}

/** This interface's own name among those of Nagi's windows. */
const own = () =>
  (window as { __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: string } } } })
    .__TAURI_INTERNALS__?.metadata?.currentWebview?.label ?? "ui";

/** Hears what is said to this window. Without a target it would hear the others' too. */
export function on<K extends keyof Events>(
  event: K,
  handler: (payload: Events[K]) => void,
): Promise<UnlistenFn> {
  return listen<Events[K]>(event, (e) => handler(e.payload), {
    target: { kind: "Webview", label: own() },
  });
}
