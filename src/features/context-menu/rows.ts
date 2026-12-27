/** WebView2's list for a right click, turned into the rows of Nagi's own menu. */
import type { NativeMenu, NativeMenuItem } from "../../lib/contracts";
import type { MenuItem } from "../../ui";

/** Takes the id of a row of WebView2's list, to be run when the menu has closed. */
export type Pick = (id: number) => void;

/** No separator first, last or twice. */
function tidy(rows: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const row of rows) {
    if (row !== "separator" || (out.length > 0 && out.at(-1) !== "separator")) out.push(row);
  }
  if (out.at(-1) === "separator") out.pop();
  return out;
}

/** Nagi's own rows come first, named as they are labelled. WebView2's begin in lower case. */
const isOwn = (item: NativeMenuItem | undefined) => /^\p{Lu}/u.test(item?.name ?? "");

/** What Nagi adds to a page's menu, each where it makes sense. */
interface OwnRows {
  /** Puts the selected words in a note. */
  note?: () => void;
  /** Opens the link in an incognito window. Stands under the row that opens it in a tab. */
  incognito?: () => void;
}

/** A web page's menu: the same rows, in the same order, with a line after Nagi's own. */
export function pageRows(list: NativeMenuItem[], pick: Pick, own: OwnRows = {}): MenuItem[] {
  return tidy([
    ...(own.note ? [{ label: "Add to note", onSelect: own.note }] : []),
    ...list.flatMap((item, i): MenuItem[] => {
      const row = rowOf(item, pick);
      if (own.incognito && item.name === "openLinkInNewWindow")
        return [row, { label: "Open link in incognito window", onSelect: own.incognito }];
      return isOwn(item) && !isOwn(list[i + 1]) ? [row, "separator"] : [row];
    }),
  ]);
}

function rowOf(item: NativeMenuItem, pick: Pick): MenuItem {
  if (item.kind === "separator") return "separator";
  const row = { label: item.label, hint: item.shortcut || undefined, disabled: !item.enabled };
  if (item.kind === "submenu") return { ...row, items: pageRows(item.children, pick) };
  const checked = item.kind === "command" ? undefined : item.checked;
  return { ...row, checked, onSelect: () => pick(item.id) };
}

/** What an editor of code or Markdown does itself, where WebView2 cannot. */
export interface History {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  selectAll: () => void;
}

export interface Doing {
  pick: Pick;
  /** Set when the click was in a CodeMirror editor. */
  editor?: History;
  /** Opens the question box on the selected part of a page. */
  ask?: () => void;
  /** Adds text to the message being written, when there is a message box to add it to. */
  attach?: (text: string) => void;
  copyText: (text: string) => void;
}

/** The menu of Nagi's own interface: for writing, for selected text, for a link, or none. */
export function interfaceRows(asked: NativeMenu, target: Element | null, does: Doing): MenuItem[] {
  const find = (name: string) => asked.items.find((i) => i.name === name);
  /** A row WebView2 carries out. It is off when WebView2 did not offer it. */
  const native = (label: string, hint: string | undefined, ...names: string[]): MenuItem => {
    const offered = names.map((name) => find(name));
    const item = offered.find((i) => i?.enabled) ?? offered.find((i) => i);
    return {
      label,
      hint,
      disabled: !item?.enabled,
      onSelect: item && (() => does.pick(item.id)),
    };
  };

  const rows: MenuItem[] = [];
  // The terminal's keys for these belong to the program running in it.
  if (target?.closest(".xterm")) {
    rows.push(native("Copy", undefined, "copy"), native("Paste", undefined, "paste"));
  } else if (asked.editable) {
    for (const item of asked.items) {
      if (item.name !== "spellcheck" && item.name !== "addToDictionary") continue;
      rows.push({ label: item.label, disabled: !item.enabled, onSelect: () => does.pick(item.id) });
    }
    rows.push("separator");
    const editor = does.editor;
    if (editor) {
      rows.push(
        { label: "Undo", hint: "Ctrl+Z", disabled: !editor.canUndo, onSelect: editor.undo },
        { label: "Redo", hint: "Ctrl+Y", disabled: !editor.canRedo, onSelect: editor.redo },
      );
    } else {
      rows.push(native("Undo", "Ctrl+Z", "undo"), native("Redo", "Ctrl+Y", "redo"));
    }
    rows.push(
      "separator",
      native("Cut", "Ctrl+X", "cut"),
      native("Copy", "Ctrl+C", "copy"),
      native("Paste", "Ctrl+V", "paste"),
      // A plain field has only the one paste, which is already plain.
      native("Paste as plain text", "Ctrl+Shift+V", "pasteAndMatchStyle", "paste"),
      editor
        ? { label: "Select all", hint: "Ctrl+A", onSelect: editor.selectAll }
        : native("Select all", "Ctrl+A", "selectAll"),
    );
    const field = target?.closest<HTMLInputElement>(".sh-address input");
    const paste = find("paste");
    if (field && paste) {
      const go = () => {
        // The field sends on what arrives next, in place of all that is in it.
        field.dataset.go = "";
        field.select();
        does.pick(paste.id);
      };
      const at = rows.findIndex((r) => r !== "separator" && "label" in r && r.label === "Paste");
      rows.splice(at + 1, 0, { label: "Paste and go", disabled: !paste.enabled, onSelect: go });
    }
    if (does.ask) rows.push("separator", { label: "Ask Nagi about this", onSelect: does.ask });
  } else {
    const link = target?.closest<HTMLAnchorElement>("a[href]");
    if (link) {
      const address = link.getAttribute("href") ?? "";
      rows.push({ label: "Open", onSelect: () => link.click() });
      // Other links are Nagi's own, to a page or a source, and mean nothing elsewhere.
      if (/^(https?|mailto):/i.test(address)) {
        rows.push({ label: "Copy link", onSelect: () => does.copyText(address) });
      }
    }
    const selected = asked.selection.trim();
    if (selected) {
      rows.push("separator", native("Copy", "Ctrl+C", "copy"));
      const attach = does.attach;
      if (attach) rows.push({ label: "Add to this message", onSelect: () => attach(selected) });
    }
  }
  // Only a debug build of Nagi offers it.
  const inspect = find("inspectElement");
  if (inspect) rows.push("separator", { label: "Inspect", onSelect: () => does.pick(inspect.id) });
  return tidy(rows);
}
