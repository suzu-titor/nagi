import { createEffect, createSignal, Show } from "solid-js";
import { Button, Dialog, type MenuItem } from "../../ui";

export interface SnoozePreset {
  id: string;
  label: string;
  whenLabel: string;
  /** Epoch ms, or -1 for indefinitely. */
  until: number;
}

const HOUR = 60 * 60 * 1000;

function formatShortTime(d: Date): string {
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatDayTime(d: Date): string {
  const day = d.toLocaleDateString([], { weekday: "short" });
  return `${day} ${formatShortTime(d)}`;
}

/** Computes snooze presets relative to `now`. */
export function resolveSnoozePresets(now: Date = new Date()): SnoozePreset[] {
  const presets: SnoozePreset[] = [];
  const oneHour = new Date(now.getTime() + HOUR);
  presets.push({
    id: "1h",
    label: "In 1 hour",
    whenLabel: formatShortTime(oneHour),
    until: oneHour.getTime(),
  });
  const threeHours = new Date(now.getTime() + 3 * HOUR);
  presets.push({
    id: "3h",
    label: "In 3 hours",
    whenLabel: formatShortTime(threeHours),
    until: threeHours.getTime(),
  });
  const tonight = new Date(now);
  tonight.setHours(18, 0, 0, 0);
  if (tonight.getTime() - now.getTime() > 30 * 60 * 1000) {
    presets.push({
      id: "tonight",
      label: "Tonight",
      whenLabel: formatShortTime(tonight),
      until: tonight.getTime(),
    });
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  presets.push({
    id: "tomorrow",
    label: "Tomorrow morning",
    whenLabel: formatDayTime(tomorrow),
    until: tomorrow.getTime(),
  });
  const nextWeek = new Date(now);
  const daysUntilMonday = (8 - nextWeek.getDay()) % 7 || 7;
  nextWeek.setDate(nextWeek.getDate() + daysUntilMonday);
  nextWeek.setHours(9, 0, 0, 0);
  presets.push({
    id: "next-week",
    label: "Next week",
    whenLabel: formatDayTime(nextWeek),
    until: nextWeek.getTime(),
  });
  presets.push({
    id: "indefinite",
    label: "Indefinitely",
    whenLabel: "",
    until: -1,
  });
  return presets;
}

/** Builds menu items for snoozing one or more conversations. */
export function buildSnoozeMenuItems(
  onPick: (until: number) => void,
  onCustom: () => void,
  now: Date = new Date(),
): MenuItem[] {
  const presets = resolveSnoozePresets(now);
  const timed = presets.filter((p) => p.until !== -1);
  const indefinite = presets.find((p) => p.until === -1);
  return [
    ...timed.map((preset) => ({
      label: preset.label,
      hint: preset.whenLabel,
      onSelect: () => onPick(preset.until),
    })),
    "separator",
    {
      label: "Custom…",
      icon: "clock",
      onSelect: onCustom,
    },
    ...(indefinite
      ? [
          {
            label: indefinite.label,
            onSelect: () => onPick(indefinite.until),
          },
        ]
      : []),
  ];
}

function toDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toTimeInput(d: Date): string {
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/** Dialog for picking an exact date and time to wake a snoozed conversation. */
export function CustomSnoozeDialog(props: {
  open: boolean;
  title?: string;
  onClose: () => void;
  onSnooze: (until: number) => void;
}) {
  const [date, setDate] = createSignal("");
  const [time, setTime] = createSignal("09:00");
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    if (!props.open) return;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    setDate(toDateInput(tomorrow));
    setTime(toTimeInput(tomorrow));
    setError(null);
  });

  const submit = (e?: Event) => {
    e?.preventDefault();
    const parsed = new Date(`${date()}T${time()}`);
    if (Number.isNaN(parsed.getTime())) {
      setError("Choose a valid date and time.");
      return;
    }
    if (parsed.getTime() <= Date.now()) {
      setError("Choose a time in the future.");
      return;
    }
    props.onSnooze(parsed.getTime());
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      title={props.title ? `Snooze “${props.title}”` : "Snooze until"}
      onClose={props.onClose}
      footer={
        <>
          <Button kind="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" onClick={() => submit()}>
            Snooze
          </Button>
        </>
      }
    >
      <form class="rl-form" onSubmit={submit}>
        <p class="rl-form-note">
          It wakes up on its own when the time comes, or earlier if it needs your approval, asks a
          question, fails, or gets a new message.
        </p>
        <div class="rl-form-row">
          <label class="rl-field">
            <span>Date</span>
            <input
              type="date"
              value={date()}
              min={toDateInput(new Date())}
              onInput={(e) => {
                setDate(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>
          <label class="rl-field">
            <span>Time</span>
            <input
              type="time"
              value={time()}
              onInput={(e) => {
                setTime(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>
        </div>
        <Show when={error()}>
          {(msg) => (
            <p class="rl-form-error" role="alert">
              {msg()}
            </p>
          )}
        </Show>
      </form>
    </Dialog>
  );
}
