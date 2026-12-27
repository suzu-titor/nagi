// What an assistant sees of its page, and where its clicks go. Runs in a world of Nagi's own,
// which the page's scripts cannot reach. What is in a password field never leaves the page.
(what, given) => {
  globalThis.nagiParts ??= { refs: new Map(), names: new WeakMap(), next: 1 };
  const kept = globalThis.nagiParts;
  const said = (s) =>
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim();
  // biome-ignore lint/performance/useDomNodeTextContent: only what can be seen counts.
  const words = (el) => said(el?.innerText);
  const cut = (s, most) => (s.length > most ? `${s.slice(0, most)}…` : s);
  const refOf = (el) => {
    let ref = kept.names.get(el);
    if (!ref) {
      ref = `e${kept.next++}`;
      kept.names.set(el, ref);
      kept.refs.set(ref, new WeakRef(el));
    }
    return ref;
  };
  const seen = (el) =>
    el.checkVisibility?.({ visibilityProperty: true, contentVisibilityAuto: false }) !== false;
  const secret = (el) =>
    el.type === "password" ||
    /(^|\s)(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || "");
  const TEXTUAL = /^(text|search|email|tel|url|number|password|)$/;
  const PICKED = /^(date|time|datetime-local|month|week|color|range)$/;
  const ROLES =
    /^(button|link|tab|menuitem|menuitemcheckbox|menuitemradio|checkbox|switch|radio|option|combobox|textbox|searchbox|slider|treeitem)$/;

  const kindOf = (el) => {
    const role = said(el.getAttribute("role")).toLowerCase();
    if (el.localName === "input") {
      if (el.type === "hidden") return null;
      if (/^(checkbox|radio)$/.test(el.type)) return role || el.type;
      if (/^(button|submit|reset|image)$/.test(el.type)) return "button";
      return el.type === "file" ? "file field" : `${el.type || "text"} field`;
    }
    if (el.localName === "textarea") return "text field";
    if (el.localName === "select") return "choice";
    if (ROLES.test(role)) return role;
    if (el.localName === "a" && el.hasAttribute("href")) return "link";
    if (el.localName === "button" || el.localName === "summary") return "button";
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return "text field";
    // What only a script makes a button of shows it by its pointer.
    const hand = (e) => e && getComputedStyle(e).cursor === "pointer";
    return hand(el) && !hand(el.parentElement) ? "clickable" : null;
  };
  const nameOf = (el) => {
    const by = said(el.getAttribute("aria-labelledby"))
      .split(" ")
      .map((id) => id && said(el.getRootNode().getElementById?.(id)?.textContent))
      .join(" ");
    const labels = [...(el.labels ?? [])].map((l) => words(l)).join(" ");
    const field = /^(input|textarea|select)$/.test(el.localName);
    const shown = field
      ? /^(button|submit|reset)$/.test(el.type) && el.value
      : words(el) || said(el.querySelector?.("img[alt], svg title")?.alt);
    const other = el.placeholder || el.title || el.alt || el.name;
    return cut(
      said(el.getAttribute("aria-label")) || said(by) || said(labels) || said(shown) || said(other),
      120,
    );
  };
  const stateOf = (el) => {
    const out = [];
    const aria = (name) => el.getAttribute(`aria-${name}`);
    if (el.disabled || aria("disabled") === "true") out.push("disabled");
    if (el.checked || aria("checked") === "true") out.push("checked");
    if (aria("selected") === "true") out.push("selected");
    if (aria("pressed") === "true") out.push("pressed");
    if (aria("expanded")) out.push(aria("expanded") === "true" ? "open" : "closed");
    if (el.required) out.push("required");
    if (aria("invalid") === "true" || (el.value && el.validity?.valid === false))
      out.push("invalid");
    if (el === el.getRootNode().activeElement) out.push("focused");
    return out.length ? ` (${out.join(", ")})` : "";
  };
  const holds = (el) => {
    if (el.localName === "select") {
      const names = [...el.options].slice(0, 30).map((o) => said(o.label));
      const now = said(el.selectedOptions[0]?.label);
      return ` = ${JSON.stringify(now)} of ${cut(names.join(" | "), 400)}`;
    }
    const field =
      el.localName === "textarea" ||
      (el.localName === "input" && (TEXTUAL.test(el.type) || PICKED.test(el.type)));
    if (!field || !el.value) return "";
    return secret(el) ? " = (filled in, not shown)" : ` = ${JSON.stringify(cut(el.value, 400))}`;
  };
  const line = (el, kind) => {
    const name = nameOf(el);
    let to = "";
    if (el.localName === "a" && el.href) {
      const url = el.href.startsWith(location.origin)
        ? el.href.slice(location.origin.length)
        : el.href;
      to = ` -> ${cut(url, 200)}`;
    }
    return `[${refOf(el)}] ${kind}${name ? ` ${JSON.stringify(name)}` : ""}${holds(el)}${stateOf(el)}${to}`;
  };

  /** The page from top to bottom: its words, and every part that can be used with its name. */
  const outline = () => {
    const out = [];
    let now = "";
    let nodes = 0;
    const flush = () => {
      const text = said(now);
      if (text && !/^(#+|-|\|)$/.test(text)) out.push(text);
      now = "";
    };
    const inside = (el) => {
      if (el.shadowRoot) return [...el.shadowRoot.childNodes];
      const given = el.localName === "slot" ? el.assignedNodes({ flatten: true }) : [];
      return given.length ? given : [...el.childNodes];
    };
    const walk = (node) => {
      if (++nodes > 30000) return;
      if (node.nodeType === 3) {
        now += node.data;
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      if (/^(script|style|noscript|template|head|link|meta|br|hr)$/.test(el.localName)) {
        if (el.localName === "br") flush();
        return;
      }
      if (!seen(el)) return;
      if (/^i?frame$/.test(el.localName)) {
        flush();
        out.push(`(a frame of ${cut(said(el.src), 200) || "the page"}, which cannot be read)`);
        return;
      }
      if (/^(svg|canvas|video|audio|img)$/.test(el.localName)) {
        const name = said(el.getAttribute("aria-label") || el.alt || el.title);
        if (name)
          now += ` (${el.localName === "img" ? "picture" : el.localName}: ${cut(name, 160)}) `;
        else if (/^(canvas|video|audio)$/.test(el.localName)) now += ` (${el.localName}) `;
        return;
      }
      const kind = kindOf(el);
      if (kind) {
        const more =
          kind === "clickable" && el.querySelector("a[href], button, input, select, textarea");
        flush();
        out.push(line(el, kind));
        if (!more) return;
      }
      const level = /^h([1-6])$/.exec(el.localName)?.[1];
      const inline = getComputedStyle(el).display.startsWith("inline");
      if (!inline || level) flush();
      if (level) now = `${"#".repeat(Number(level))} `;
      else if (el.localName === "li") now = "- ";
      else if (/^t[dh]$/.test(el.localName)) now = "| ";
      for (const child of inside(el)) walk(child);
      if (!inline || level) flush();
      else now += " ";
    };
    if (document.body) walk(document.body);
    flush();
    return out.join("\n");
  };

  const scrolled = () => {
    const root = document.scrollingElement ?? document.documentElement;
    return { top: Math.round(root.scrollTop), all: root.scrollHeight, view: innerHeight };
  };
  const find = (ref) => {
    const el = kept.refs.get(ref)?.deref();
    return el?.isConnected ? el : null;
  };
  const at = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const deeper = hit.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === hit) break;
      hit = deeper;
    }
    return hit;
  };
  /** Whether a click on `hit` is a click on `el`, also through the borders of components. */
  const reaches = (hit, el) => {
    for (let n = hit; n; n = n.parentNode ?? n.host) if (n === el) return true;
    return hit?.closest?.("label")?.control === el || !!hit?.contains?.(el);
  };

  if (what === "read") {
    return {
      text: outline(),
      scroll: scrolled(),
      // Embedded in the page itself, such as a file shown by the browser.
      file: document.contentType.startsWith("text/html") ? null : document.contentType,
    };
  }
  if (what === "holds") {
    const has = words(document.body).toLowerCase().includes(said(given).toLowerCase());
    return { has };
  }
  if (what === "scroll") {
    const el = given.ref ? find(given.ref) : null;
    if (given.ref && !el) return { gone: true };
    if (el && !given.to) {
      el.scrollIntoView({ block: "center", behavior: "instant" });
      return { scroll: scrolled() };
    }
    const moves = (e) =>
      e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY);
    const root = document.scrollingElement ?? document.documentElement;
    let box = el ?? at(innerWidth / 2, innerHeight / 2);
    while (box && box !== root && !moves(box)) box = box.parentElement;
    box ??= root;
    const page = Math.round(box.clientHeight * 0.85);
    const by = { up: -page, down: page, top: -box.scrollHeight, bottom: box.scrollHeight }[
      given.to
    ];
    const before = box.scrollTop;
    box.scrollBy({ top: by, behavior: "instant" });
    return {
      moved: Math.round(box.scrollTop - before),
      left: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop),
      scroll: scrolled(),
    };
  }

  // Everything else is about one part.
  const el = find(given.ref);
  if (!el) return { gone: true };
  const kind = kindOf(el) ?? el.localName;
  const name = nameOf(el);
  if (what === "target") {
    if (!seen(el)) return { hidden: true };
    if (el.disabled) return { disabled: true };
    // Windows would open these over whatever the person is doing.
    if (el.localName === "select" || (el.localName === "input" && PICKED.test(el.type)))
      return { set: true };
    if (el.type === "file") return { file: true };
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = [...el.getClientRects()].find((r) => r.width > 0 && r.height > 0);
    if (!box) return { hidden: true };
    const x = Math.min(Math.max(box.x + box.width / 2, 1), innerWidth - 1);
    const y = Math.min(Math.max(box.y + box.height / 2, 1), innerHeight - 1);
    const hit = at(x, y);
    const over = hit && !reaches(hit, el) ? nameOf(hit) || hit.localName : null;
    const spot = { x: box.x, y: box.y, width: box.width, height: box.height };
    return { x, y, over, kind, name, spot, ratio: devicePixelRatio };
  }
  if (what === "fill") {
    if (el.disabled || el.readOnly) return { disabled: true };
    const told = () => {
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    };
    if (el.localName === "select") {
      const wanted = said(given.text).toLowerCase();
      const all = [...el.options];
      const optionBy = (test) => all.find((o) => !o.disabled && test(o));
      const option =
        optionBy((o) => said(o.label).toLowerCase() === wanted) ??
        optionBy((o) => o.value.toLowerCase() === wanted) ??
        optionBy((o) => wanted && said(o.label).toLowerCase().includes(wanted));
      if (!option) return { options: cut(all.map((o) => said(o.label)).join(" | "), 800) };
      el.value = option.value;
      told();
      return { done: true };
    }
    if (el.localName === "input" && PICKED.test(el.type)) {
      el.value = given.text;
      if (el.value !== given.text) return { form: el.type, value: el.value };
      told();
      return { done: true };
    }
    const field =
      el.localName === "textarea" || (el.localName === "input" && TEXTUAL.test(el.type));
    if (!field && !el.isContentEditable) return { none: true };
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.focus();
    if (field) el.select();
    else getSelection()?.selectAllChildren(el);
    return { ready: true, empty: field ? !el.value : !words(el) };
  }
  if (what === "value") {
    if (secret(el)) return { value: null };
    return { value: "value" in el ? String(el.value) : words(el) };
  }
  return null;
};
