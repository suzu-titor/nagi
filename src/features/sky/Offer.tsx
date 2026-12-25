/** One line about the Christmas theme, on one visit a day over three days, until it is tried or refused. */
import { onMount, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { Button, showToast } from "../../ui";
import { saveSection } from "../shell/data";
import { shownTheme } from "../themes/appearance";
import { HOLIDAY } from "../themes/presets";
import { dayOf, isChristmas, isFestive } from "./season";

export function Offer() {
  const now = Date.now();
  const sky = () => settings()?.sky;
  // Asked once, as the screen opens: saying that it was shown must not take it away.
  const due =
    isChristmas(now) &&
    !sky()?.noOffers &&
    sky()?.offered !== dayOf(now) &&
    !isFestive(shownTheme());
  onMount(() => {
    if (due) void saveSection("sky", { offered: dayOf(now) });
  });

  const wear = async () => {
    const before = settings()?.look;
    if (!before) return;
    const id = (base: string) => HOLIDAY.find((t) => t.base === base)?.id ?? "";
    await saveSection("look", { lightTheme: id("light"), darkTheme: id("dark") });
    showToast("Wearing the Christmas themes", {
      action: {
        label: "Undo",
        run: () =>
          void saveSection("look", { lightTheme: before.lightTheme, darkTheme: before.darkTheme }),
      },
    });
  };
  return (
    <Show when={due && !sky()?.noOffers && !isFestive(shownTheme())}>
      <p class="gr-offer">
        <span>Nagi has a Christmas theme until 6 January.</span>
        <Button kind="quiet" onClick={() => void wear()}>
          Try it
        </Button>
        <Button kind="quiet" onClick={() => void saveSection("sky", { noOffers: true })}>
          No thanks
        </Button>
      </p>
    </Show>
  );
}
