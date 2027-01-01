/**
 * Recovery banner when a Build run hits a provider's usage limit:
 * lets the person schedule an automatic resume at reset time (while Nagi stays open)
 * or snooze the conversation until reset. Never bypasses provider limits.
 */
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { unwrap } from "solid-js/store";
import type { AgentRun } from "../../lib/contracts";
import { Button, Icon, showToast } from "../../ui";
import { openSummary } from "../shell/rail";
import { snoozeThread } from "../shell/thread-actions";
import { parseLimitReset } from "./limit-reset";
import { activeRun, focusComposer, patchDraft, send } from "./state";

export { type LimitResetInfo, parseLimitReset } from "./limit-reset";

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function LimitBanner(props: { run: AgentRun; onRetry: () => void }) {
  const info = () => parseLimitReset(props.run.message);
  const [armed, setArmed] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());

  const resumeNow = async () => {
    setArmed(false);
    if (activeRun()) return;
    patchDraft({
      text: props.run.text,
      attachments: structuredClone(unwrap(props.run.context)),
    });
    focusComposer();
    await send();
  };

  createEffect(() => {
    if (!armed()) return;
    const at = info().resetAt;
    if (!at) {
      setArmed(false);
      return;
    }
    setNow(Date.now());
    const tick = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= at) {
        clearInterval(tick);
        void resumeNow();
      }
    }, 1000);
    onCleanup(() => clearInterval(tick));
  });

  const snoozeUntilReset = async () => {
    const at = info().resetAt;
    const summary = openSummary();
    if (!at || !summary) return;
    const ok = await snoozeThread(summary, at);
    if (ok) showToast(`Snoozed until ${info().label ?? "reset"}`);
  };

  return (
    <div class="wk-error wk-limit" role="status" data-state="limited">
      <Icon name="clock" size={15} />
      <div class="wk-limit-body">
        <span class="wk-error-text">{props.run.message}</span>
        <Show when={armed() && info().resetAt}>
          {(at) => (
            <span class="wk-limit-countdown">
              Resuming automatically in {formatRemaining(at() - now())} while Nagi stays open
            </span>
          )}
        </Show>
      </div>
      <div class="wk-limit-acts">
        <Show when={info().resetAt && !activeRun()}>
          <Show
            when={!armed()}
            fallback={
              <Button kind="quiet" onClick={() => setArmed(false)}>
                Cancel resume
              </Button>
            }
          >
            <Button kind="primary" onClick={() => setArmed(true)}>
              Resume at {info().label}
            </Button>
          </Show>
          <Show when={openSummary()}>
            <Button kind="quiet" onClick={() => void snoozeUntilReset()}>
              Snooze until reset
            </Button>
          </Show>
        </Show>
        <Show when={!activeRun()}>
          <Button kind="quiet" onClick={props.onRetry}>
            Retry
          </Button>
        </Show>
      </div>
    </div>
  );
}
