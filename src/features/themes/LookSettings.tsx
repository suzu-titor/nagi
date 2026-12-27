import { createUniqueId, Show } from "solid-js";
import { settings } from "../../lib/app-state";
import { DENSITIES, FONTS, LOOK, type Look, MOTIONS } from "../../lib/prefs/look";
import { Button } from "../../ui";
import { Choice, Group, Row, Slider, Toggle } from "../settings/parts";
import { saveSection, saveSettings } from "../shell/data";
import { look, setDraftLook, shownTheme, systemSolid } from "./appearance";
import { Picker } from "./Picker";
import { FONT_NAMES, usableAccent } from "./vars";
import "./themes.css";

/** Null is the theme's own. The rest are picked to sit well with any of them. */
export const ACCENTS: { name: string; colour: string | null }[] = [
  { name: "The theme's own", colour: null },
  { name: "Plum", colour: "#7c3f76" },
  { name: "Rose", colour: "#a93a5e" },
  { name: "Clay", colour: "#94482c" },
  { name: "Amber", colour: "#80560a" },
  { name: "Moss", colour: "#4d6b2a" },
  { name: "Teal", colour: "#15706a" },
];

const DENSITY_NAMES: Record<Look["density"], string> = {
  compact: "Compact",
  regular: "Regular",
  roomy: "Roomy",
};
const MOTION_NAMES: Record<Look["motion"], string> = {
  system: "Match the system",
  full: "Full",
  less: "Less",
};

const change = (patch: Partial<Look>) => {
  void saveSection("look", patch);
  setDraftLook({});
};
const percent = (value: number) => `${Math.round(value * 100)}%`;
const corners = (value: number) => (value === 0 ? "Square" : percent(value));
const glass = (value: number) => (value === 0 ? "Solid" : percent(value));

function Accent() {
  const id = createUniqueId();
  const chosen = () => settings()?.look.accent ?? null;
  const shown = (colour: string | null) => usableAccent(shownTheme(), colour);
  const custom = () => {
    const value = chosen();
    return value !== null && !ACCENTS.some((a) => a.colour === value);
  };
  const moved = () => {
    const value = chosen();
    return value !== null && shown(value) !== value;
  };
  return (
    <Row
      label="Accent colour"
      also="highlight button switch"
      note={
        <Show
          when={moved()}
          fallback="Used on the main button, switches and where the keyboard is."
        >
          Shown a little {shownTheme().base === "dark" ? "lighter" : "darker"} on this theme, so it
          can be seen.
        </Show>
      }
      wide
    >
      <div class="th-accents">
        <Picker
          label="Accent colour"
          class="th-swatches"
          items={ACCENTS}
          chosen={(a) => a.colour === chosen()}
          choose={(a) => change({ accent: a.colour })}
          name={(a) => a.name}
        >
          {(a) => (
            <span
              class="th-swatch"
              data-own={a.colour === null ? "" : undefined}
              style={{ "--swatch": shown(a.colour) }}
            />
          )}
        </Picker>
        <label class="th-custom" data-chosen={custom() ? "" : undefined} for={id}>
          <input
            id={id}
            type="color"
            value={chosen() ?? shownTheme().colors.accent}
            onInput={(e) => setDraftLook({ accent: e.currentTarget.value })}
            onChange={(e) => change({ accent: e.currentTarget.value })}
          />
          <span>Another colour</span>
        </label>
      </div>
    </Row>
  );
}

export function LookSettings() {
  const saved = () => settings()?.look ?? LOOK;
  const fonts = FONTS.map((value) => ({ value, label: FONT_NAMES[value] }));
  return (
    <>
      <Group title="Colour and type">
        <Accent />
        <Choice
          label="Interface font"
          also="typeface menus buttons"
          value={saved().uiFont}
          options={fonts}
          set={(uiFont) => change({ uiFont })}
        />
        <Choice
          label="Reading font"
          note="For replies and notebook pages, unless Notebook font says otherwise."
          also="typeface conversation notebook"
          value={saved().readFont}
          options={fonts}
          set={(readFont) => change({ readFont })}
        />
        <Slider
          label="Text size"
          also="larger smaller zoom font"
          min={0.9}
          max={1.25}
          step={0.05}
          value={saved().textSize}
          shown={percent(look().textSize)}
          preview={(textSize) => setDraftLook({ textSize })}
          set={(textSize) => change({ textSize })}
        />
      </Group>
      <Group title="Shape and movement">
        <Choice
          label="Density"
          note="How much room rows and buttons get."
          also="compact comfortable spacing"
          value={saved().density}
          options={DENSITIES.map((value) => ({ value, label: DENSITY_NAMES[value] }))}
          set={(density) => change({ density })}
        />
        <Slider
          label="Corners"
          also="rounded radius square"
          min={0}
          max={1.4}
          step={0.1}
          value={saved().corners}
          shown={corners(Math.round(look().corners * 10) / 10)}
          preview={(value) => setDraftLook({ corners: value })}
          set={(value) => change({ corners: Math.round(value * 10) / 10 })}
        />
        <Show
          when={!systemSolid() && !settings()?.reduceTransparency}
          fallback={
            <Row
              label="Glass"
              also="blur translucent"
              note={
                systemSolid()
                  ? "The system has transparency effects turned off, so menus are solid."
                  : "Off while Reduce transparency is on."
              }
            >
              <span class="st-value">Solid</span>
            </Row>
          }
        >
          <Slider
            label="Glass"
            note="How much shows through menus and floating controls."
            also="blur translucent transparency"
            min={0}
            max={1}
            step={0.1}
            value={saved().glass}
            shown={glass(Math.round(look().glass * 10) / 10)}
            preview={(value) => setDraftLook({ glass: value })}
            set={(value) => change({ glass: Math.round(value * 10) / 10 })}
          />
        </Show>
        <Toggle
          label="Reduce transparency"
          note="Makes menus and floating controls solid."
          also="glass blur"
          on={settings()?.reduceTransparency ?? false}
          set={(reduceTransparency) => void saveSettings({ reduceTransparency })}
        />
        <Choice
          label="Motion"
          also="animation reduce movement"
          value={saved().motion}
          options={MOTIONS.map((value) => ({ value, label: MOTION_NAMES[value] }))}
          set={(motion) => change({ motion })}
        />
        <Row label="Start over" also="reset default look" note="Keeps your themes.">
          <Button
            onClick={() => {
              const now = saved();
              change({ ...LOOK, lightTheme: now.lightTheme, darkTheme: now.darkTheme });
            }}
          >
            Reset look
          </Button>
        </Row>
      </Group>
    </>
  );
}
