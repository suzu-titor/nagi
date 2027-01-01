import { createSignal, createUniqueId, For, onMount, Show } from "solid-js";
import { Button, IconButton, rowsMove } from "../../ui";
import { Row } from "../settings/parts";
import {
  addCalendar,
  calendars,
  connectGoogle,
  loadCalendars,
  removeCalendar,
  showCalendar,
} from "./calendars";

/** Which calendars the widget shows, and where more come from. */
export function CalendarSettings(props: { newTab: (url: string) => Promise<unknown> }) {
  onMount(() => void loadCalendars());
  const id = createUniqueId();
  const [address, setAddress] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [adding, setAdding] = createSignal(false);

  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!address().trim() || adding()) return;
    setAdding(true);
    const wrong = await addCalendar(address());
    setProblem(wrong ?? "");
    if (!wrong) setAddress("");
    setAdding(false);
  };

  return (
    <>
      <Row
        label="Google Calendar"
        also="calendar google events sync connect"
        note="Nagi reads your events and changes none. It opens Google’s settings, where you choose a calendar."
      >
        <Button onClick={() => void connectGoogle(props.newTab)}>
          {calendars().some((c) => c.google) ? "Connect another" : "Connect"}
        </Button>
      </Row>
      <Show when={calendars().length}>
        <ul ref={rowsMove} class="nt-kept" aria-label="Connected calendars">
          <For each={calendars()}>
            {(calendar) => (
              <li>
                <label>
                  <input
                    type="checkbox"
                    checked={calendar.shown}
                    onChange={(e) => void showCalendar(calendar.id, e.currentTarget.checked)}
                  />
                  <span>{calendar.name}</span>
                </label>
                <IconButton
                  icon="trash"
                  label={`Remove ${calendar.name}`}
                  size={14}
                  onClick={() => void removeCalendar(calendar.id)}
                />
                <Show when={calendar.problem}>
                  <p class="nt-problem">{calendar.problem}</p>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Row
        label="Another calendar"
        also="calendar ics ical outlook icloud address"
        note="Outlook, iCloud and others give an address that ends in .ics."
        for={id}
        wide
      >
        <form class="nt-address" onSubmit={add}>
          <input
            id={id}
            class="nt-input"
            type="text"
            placeholder="https://"
            autocomplete="off"
            spellcheck={false}
            value={address()}
            onInput={(e) => setAddress(e.currentTarget.value)}
          />
          <Button type="submit" disabled={!address().trim() || adding()}>
            {adding() ? "Adding" : "Add"}
          </Button>
        </form>
        <Show when={problem()}>
          <p class="nt-problem" role="alert">
            {problem()}
          </p>
        </Show>
      </Row>
    </>
  );
}
