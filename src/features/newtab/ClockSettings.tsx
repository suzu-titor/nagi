/** Everything about the clock, previewed on the page as it is chosen. */
import { createUniqueId, For, Show } from "solid-js";
import { FONTS } from "../../lib/prefs/look";
import type { Widget } from "../../lib/prefs/newtab";
import { Segmented } from "../../ui";
import { Choice, Row, Slider, Toggle } from "../settings/parts";
import { FONT_NAMES } from "../themes/vars";
import {
  type ClockOptions,
  clockOptions,
  DATE_FORMATS,
  dateText,
  PLACES,
  PRESET_NAMES,
  PRESETS,
  type Preset,
} from "./clock-options";
import { setOptions, showOptions } from "./model";
import { useLocale } from "./now";
import { ClockFace } from "./widgets/Clock";

/** A fixed moment, so the small drawings stand still. */
const SAMPLE = new Date(2026, 4, 14, 9, 41, 8);
const SWATCHES = ["#1f6b5c", "#8a4b2a", "#5b4a86", "#a33b5a", "#f2ede3"];
const PLACE_NAMES = {
  start: ["left", "top"],
  center: ["centre", "middle"],
  end: ["right", "bottom"],
};

export function ClockSettings(props: { widget: Widget }) {
  const options = () => clockOptions(props.widget.options);
  const locale = useLocale();
  // Radios of one name are one choice, and two pages can be open side by side.
  const group = createUniqueId();
  const set = (patch: Partial<ClockOptions>) => void setOptions(props.widget.id, patch);
  const show = (patch: Partial<ClockOptions>) => showOptions(props.widget.id, patch);
  const analog = () => options().preset === "dial";
  const pick = (preset: Preset) =>
    set({ preset, digital: preset === "dial" ? options().digital : preset });

  return (
    <>
      <Segmented
        label="Kind of clock"
        value={analog() ? "analog" : "digital"}
        options={[
          { value: "digital", label: "Digital" },
          { value: "analog", label: "Analog" },
        ]}
        onChange={(kind) => set({ preset: kind === "analog" ? "dial" : options().digital })}
      />
      <Show when={!analog()}>
        <div class="nt-presets" role="radiogroup" aria-label="Clock style">
          <For each={PRESETS.filter((p) => p !== "dial")}>
            {(preset) => (
              <label class="nt-preset">
                <input
                  type="radio"
                  name={`nt-preset-${group}`}
                  checked={options().preset === preset}
                  onChange={() => pick(preset)}
                />
                <span class="nt-thumb" aria-hidden="true">
                  <ClockFace
                    options={{ ...clockOptions({ preset }), date: preset === "ledger" }}
                    now={SAMPLE}
                    hour12={locale().hour12}
                  />
                </span>
                <span>{PRESET_NAMES[preset]}</span>
              </label>
            )}
          </For>
        </div>
        <Show when={options().preset !== "spoken"}>
          <Choice
            label="Hours"
            value={options().hours}
            options={[
              { value: "system", label: "As Windows shows them" },
              { value: "12", label: "12 hour" },
              { value: "24", label: "24 hour" },
            ]}
            set={(hours) => set({ hours })}
          />
        </Show>
      </Show>
      <Show when={options().preset !== "spoken"}>
        <Toggle label="Seconds" on={options().seconds} set={(seconds) => set({ seconds })} />
      </Show>
      <Toggle label="Date" on={options().date} set={(date) => set({ date })} />
      <Show when={options().date}>
        <Choice
          label="Date format"
          value={options().dateFormat}
          options={DATE_FORMATS.map((value) => ({ value, label: dateText(SAMPLE, value) }))}
          set={(dateFormat) => set({ dateFormat })}
        />
      </Show>
      <Show when={!analog()}>
        <Choice
          label="Font"
          value={options().font}
          options={[
            { value: "preset" as const, label: "The style's own" },
            ...FONTS.map((value) => ({ value, label: FONT_NAMES[value] })),
          ]}
          set={(font) => set({ font })}
        />
        <Slider
          label="Weight"
          value={options().weight || 100}
          min={100}
          max={800}
          step={100}
          shown={options().weight ? String(options().weight) : "Own"}
          preview={(v) => show({ weight: v < 200 ? 0 : v })}
          set={(v) => set({ weight: v < 200 ? 0 : v })}
        />
      </Show>
      <Slider
        label="Size"
        value={options().size}
        min={0.5}
        max={1.5}
        step={0.05}
        shown={`${Math.round(options().size * 100)}%`}
        preview={(size) => show({ size })}
        set={(size) => set({ size })}
      />
      <Row label="Colour">
        <div class="nt-swatches" role="radiogroup" aria-label="Clock colour">
          <label class="nt-swatch" data-plain title="Same as the text">
            <input
              type="radio"
              name={`nt-clock-colour-${group}`}
              aria-label="Same as the text"
              checked={!options().color}
              onChange={() => set({ color: null })}
            />
          </label>
          <For each={SWATCHES}>
            {(colour) => (
              <label class="nt-swatch" style={{ "--swatch": colour }}>
                <input
                  type="radio"
                  name={`nt-clock-colour-${group}`}
                  aria-label={`Colour ${colour}`}
                  checked={options().color === colour}
                  onChange={() => set({ color: colour })}
                />
              </label>
            )}
          </For>
          <input
            type="color"
            class="nt-colour"
            aria-label="Your own colour"
            value={options().color ?? "#1f6b5c"}
            onInput={(e) => show({ color: e.currentTarget.value })}
            onChange={(e) => set({ color: e.currentTarget.value })}
          />
        </div>
      </Row>
      <Slider
        label="Opacity"
        value={options().opacity}
        min={0.4}
        max={1}
        step={0.05}
        shown={`${Math.round(options().opacity * 100)}%`}
        preview={(opacity) => show({ opacity })}
        set={(opacity) => set({ opacity })}
      />
      <Row label="Position in its space">
        <div class="nt-nine" role="radiogroup" aria-label="Position">
          <For each={PLACES}>
            {(y) => (
              <For each={PLACES}>
                {(x) => (
                  <label>
                    <input
                      type="radio"
                      name={`nt-position-${group}`}
                      aria-label={`${PLACE_NAMES[y][1]} ${PLACE_NAMES[x][0]}`}
                      checked={options().alignX === x && options().alignY === y}
                      onChange={() => set({ alignX: x, alignY: y })}
                    />
                  </label>
                )}
              </For>
            )}
          </For>
        </div>
      </Row>
    </>
  );
}
