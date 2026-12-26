/** The menus that open while typing: `[[`, `@` and `#` complete names, `/` offers what to write. */
import {
  autocompletion,
  type Completion,
  closeCompletion,
  selectedCompletion,
} from "@codemirror/autocomplete";
import { type Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { render } from "solid-js/web";
import { Icon } from "../../../ui";
import { closeLink, type Item, names } from "./complete";
import { later } from "./later";
import { slash } from "./slash";

function lead(item: Completion): Node | null {
  const { icon, number, sign } = item as Item;
  const el = document.createElement("span");
  el.className = "nb-menu-lead";
  if (number !== undefined) {
    el.dataset.number = "";
    el.textContent = number ? String(number) : "";
  } else if (sign) {
    el.dataset.sign = "";
    el.textContent = sign;
  } else if (icon) {
    render(() => <Icon name={icon} />, el);
  } else return null;
  return el;
}

/** Where the first choice is what was typed, Enter does what it does anywhere else. */
const goOn = (view: EditorView) => {
  if (selectedCompletion(view.state)?.type === "typed") closeCompletion(view);
  return false;
};

export const menus: Extension = [
  later,
  // Before the keys of the menu, which would take Enter for themselves.
  Prec.highest(keymap.of([{ key: "Enter", run: goOn }])),
  EditorView.inputHandler.of(closeLink),
  autocompletion({
    override: [(context) => names(context) ?? slash(context)],
    icons: false,
    // Arrow keys, Enter and Esc come with it. The first choice is ready at once.
    interactionDelay: 0,
    activateOnTypingDelay: 0,
    tooltipClass: () => "ui-menu nb-menu",
    addToOptions: [{ render: lead, position: 10 }],
  }),
];
