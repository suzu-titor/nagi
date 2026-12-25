import { createSignal, createUniqueId, For, Match, Switch } from "solid-js";
import { settings } from "../../lib/app-state";
import { AppError, call } from "../../lib/ipc";
import type { Backdrop } from "../../lib/prefs/newtab";
import { Button, Segmented, showToast } from "../../ui";
import { Slider } from "../settings/parts";
import { skyWeather } from "../sky";
import { shownTheme } from "../themes/appearance";
import { COLOURS, css, GRADIENTS } from "./backdrop";
import { layout, prefs, setBackdrop, showBackdrop } from "./model";
import { keepPicture, PICTURE_TYPES } from "./picture";

export function BackdropSettings() {
  const backdrop = () => layout().backdrop;
  const [busy, setBusy] = createSignal(false);
  let file!: HTMLInputElement;
  const group = createUniqueId();

  const kind = (kind: Backdrop["kind"]) => {
    const now = backdrop();
    if (kind === "color") void setBackdrop({ kind, colors: [COLOURS[0]] });
    else if (kind === "gradient") {
      const first = GRADIENTS[0];
      void setBackdrop({ kind, colors: [...first.colors], angle: first.angle });
    } else if (kind === "picture") {
      // A picture is chosen before the page changes.
      if (now.kind !== "picture") file.click();
    } else void setBackdrop({ kind, colors: [], picture: null });
  };

  const choose = async (picked: File) => {
    setBusy(true);
    try {
      const { name, colors } = await keepPicture(picked);
      await setBackdrop({ kind: "picture", picture: name, colors });
      const layouts = [prefs().current, ...prefs().saved];
      const keep = layouts.flatMap((l) => l.backdrop.picture ?? []);
      await call("newtab_picture_prune", { keep: [...new Set([name, ...keep])] });
    } catch (cause) {
      showToast(cause instanceof AppError ? cause.message : "Couldn't use that picture.", {
        error: true,
      });
    }
    setBusy(false);
  };

  const gradient = (i: number) => (backdrop().colors[i] ?? GRADIENTS[0].colors[0]) as string;
  const stops = (i: number, colour: string) =>
    backdrop().colors.map((c, at) => (at === i ? colour : c));
  const brightness = () => (
    <Slider
      label="Brightness"
      value={backdrop().brightness}
      min={0.3}
      max={1.5}
      step={0.05}
      shown={`${Math.round(backdrop().brightness * 100)}%`}
      preview={(v) => showBackdrop({ brightness: v })}
      set={(v) => void setBackdrop({ brightness: v })}
    />
  );

  return (
    <div class="nt-options">
      <Segmented
        label="Backdrop"
        value={backdrop().kind}
        options={[
          { value: "theme", label: "Theme" },
          { value: "sky", label: "Sky" },
          { value: "color", label: "Colour" },
          { value: "gradient", label: "Gradient" },
          { value: "picture", label: "Picture" },
        ]}
        onChange={kind}
      />
      <input
        ref={file}
        type="file"
        class="ui-hidden"
        aria-label="Picture file"
        tabIndex={-1}
        accept={PICTURE_TYPES}
        onChange={(e) => {
          const picked = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (picked) void choose(picked);
        }}
      />
      <Switch>
        <Match when={backdrop().kind === "theme"}>
          <p class="nt-note">
            Follows your theme ({shownTheme().name}). Change the theme in Settings.
          </p>
        </Match>
        <Match when={backdrop().kind === "sky"}>
          <p class="nt-note">
            {skyWeather(settings()).place
              ? `Follows the time and the weather in ${skyWeather(settings()).place?.name}.`
              : "Follows the time. For the weather too, choose a place in Settings, Appearance."}
          </p>
        </Match>
        <Match when={backdrop().kind === "color"}>
          <div class="nt-swatches" role="radiogroup" aria-label="Colour">
            <For each={COLOURS}>
              {(colour) => (
                <label class="nt-swatch" data-large style={{ "--swatch": colour }}>
                  <input
                    type="radio"
                    name={`nt-wall-${group}`}
                    aria-label={`Colour ${colour}`}
                    checked={backdrop().colors[0] === colour}
                    onChange={() => void setBackdrop({ colors: [colour] })}
                  />
                </label>
              )}
            </For>
            <input
              type="color"
              class="nt-colour"
              aria-label="Your own colour"
              value={backdrop().colors[0] ?? COLOURS[0]}
              onInput={(e) => showBackdrop({ colors: [e.currentTarget.value] })}
              onChange={(e) => void setBackdrop({ colors: [e.currentTarget.value] })}
            />
          </div>
          {brightness()}
        </Match>
        <Match when={backdrop().kind === "gradient"}>
          <div class="nt-gradients" role="radiogroup" aria-label="Gradient">
            <For each={GRADIENTS}>
              {(g) => (
                <label>
                  <input
                    type="radio"
                    name={`nt-gradient-${group}`}
                    checked={backdrop().colors.join() === g.colors.join()}
                    onChange={() => void setBackdrop({ colors: [...g.colors], angle: g.angle })}
                  />
                  <span style={{ background: css(g.colors, g.angle) }} />
                  {g.name}
                </label>
              )}
            </For>
          </div>
          <div class="nt-stops">
            <span>Your own colours</span>
            <For each={backdrop().colors.map((_, i) => i)}>
              {(i) => (
                <input
                  type="color"
                  class="nt-colour"
                  aria-label={`Gradient colour ${i + 1}`}
                  value={gradient(i)}
                  onInput={(e) => showBackdrop({ colors: stops(i, e.currentTarget.value) })}
                  onChange={(e) => void setBackdrop({ colors: stops(i, e.currentTarget.value) })}
                />
              )}
            </For>
          </div>
          <Slider
            label="Direction"
            value={backdrop().angle}
            min={0}
            max={360}
            step={15}
            shown={`${backdrop().angle}°`}
            preview={(angle) => showBackdrop({ angle })}
            set={(angle) => void setBackdrop({ angle })}
          />
          {brightness()}
        </Match>
        <Match when={backdrop().kind === "picture"}>
          <Button disabled={busy()} onClick={() => file.click()}>
            {busy() ? "Adding the picture" : "Choose another picture"}
          </Button>
          <Slider
            label="Blur"
            value={backdrop().blur}
            min={0}
            max={40}
            step={1}
            shown={backdrop().blur ? `${backdrop().blur} px` : "Sharp"}
            preview={(blur) => showBackdrop({ blur })}
            set={(blur) => void setBackdrop({ blur })}
          />
          {brightness()}
        </Match>
      </Switch>
      <p class="nt-note">Nagi shades the backdrop where words would be hard to read.</p>
    </div>
  );
}
