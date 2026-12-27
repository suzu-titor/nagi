(function (part) {
  // A frame without an address of its own belongs to the page that made it.
  const own = location.protocol === "about:" || location.hostname === part.host;
  if (part.frame ? self === top || location.hostname !== part.host : !own) return;

  const css = part.css;
  let sheet;
  const dress = () => {
    try {
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
      }
      const worn = document.adoptedStyleSheets;
      if (!worn.includes(sheet)) document.adoptedStyleSheets = [...worn, sheet];
    } catch {}
  };
  if (css) {
    dress();
    // A page that sets its own sheets drops this one.
    document.addEventListener("DOMContentLoaded", dress);
    addEventListener("load", dress);
  }

  if (!part.steps.length) return;
  const pattern = (text) => {
    const [, source, flags] = /^\/(.+)\/([imsu]*)$/s.exec(text) ?? [];
    if (source === undefined) return (value) => value.includes(text);
    const re = new RegExp(source, flags);
    return (value) => re.test(value);
  };
  const unquoted = (text) => text.trim().replace(/^"(.*)"$/s, "$1");
  const styled = (nodes, arg, pseudo) => {
    const at = arg.indexOf(":");
    const name = arg.slice(0, at).trim();
    const fits = pattern(arg.slice(at + 1).trim());
    return nodes.filter((n) => fits(getComputedStyle(n, pseudo).getPropertyValue(name)));
  };
  const steps = {
    "css-selector": (nodes, arg, first) => {
      if (first) return [...document.querySelectorAll(arg)];
      return nodes.flatMap((n) => {
        const parent = n.parentElement;
        if (!parent) return [];
        const nth = [...parent.children].indexOf(n) + 1;
        return [...parent.querySelectorAll(`:scope > :nth-child(${nth})${arg}`)];
      });
    },
    "has-text": (nodes, arg) => {
      const fits = pattern(arg);
      return nodes.filter((n) => fits(n.textContent));
    },
    "matches-attr": (nodes, arg) => {
      const at = arg.search(/=(?=["/]|[^=]*$)/);
      const name = pattern(unquoted(at < 0 ? arg : arg.slice(0, at)));
      const value = at < 0 ? () => true : pattern(unquoted(arg.slice(at + 1)));
      const plain = unquoted(at < 0 ? arg : arg.slice(0, at));
      const named = plain.startsWith("/") ? name : (v) => v === plain;
      return nodes.filter((n) => [...n.attributes].some((a) => named(a.name) && value(a.value)));
    },
    "matches-css": (nodes, arg) => styled(nodes, arg),
    "matches-css-before": (nodes, arg) => styled(nodes, arg, "::before"),
    "matches-css-after": (nodes, arg) => styled(nodes, arg, "::after"),
    "matches-path": (nodes, arg) =>
      pattern(arg)(location.pathname + location.search) ? nodes : [],
    "min-text-length": (nodes, arg) => nodes.filter((n) => n.textContent.length >= Number(arg)),
    upward: (nodes, arg) =>
      nodes.flatMap((n) => {
        let up = n;
        if (/^\d+$/.test(arg)) for (let i = Number(arg); up && i > 0; i -= 1) up = up.parentElement;
        else up = n.parentElement?.closest(arg);
        return up ? [up] : [];
      }),
    xpath: (nodes, arg, first) =>
      (first ? [document] : nodes).flatMap((n) => {
        const found = document.evaluate(arg, n, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        return Array.from({ length: found.snapshotLength }, (_, i) => found.snapshotItem(i)).filter(
          (e) => e?.nodeType === 1,
        );
      }),
  };
  // Seen last. An element is only written to when that changes something, or the watching below
  // would never come to rest.
  const hide = (n, name, value) => {
    if (n.style.getPropertyValue(name) !== value) n.style.setProperty(name, value, "important");
  };
  const acts = {
    remove: (n) => n.remove(),
    style: (n, arg) => {
      for (const line of arg.split(";")) {
        const at = line.indexOf(":");
        if (at > 0)
          hide(
            n,
            line.slice(0, at).trim(),
            line
              .slice(at + 1)
              .replace("!important", "")
              .trim(),
          );
      }
    },
    "remove-attr": (n, arg) => n.hasAttribute(arg) && n.removeAttribute(arg),
    "remove-class": (n, arg) => n.classList.contains(arg) && n.classList.remove(arg),
  };
  const broken = new Set();
  const run = () => {
    for (const rule of part.steps) {
      if (broken.has(rule)) continue;
      try {
        let nodes = document.documentElement ? [document.documentElement] : [];
        rule.selector.forEach((step, i) => {
          nodes = [...new Set(steps[step.type](nodes, step.arg, i === 0))];
        });
        const { type, arg } = rule.action ?? {};
        for (const n of nodes) type ? acts[type](n, arg) : hide(n, "display", "none");
      } catch {
        broken.add(rule);
      }
    }
  };
  let waiting = 0;
  let pause = 120;
  const soon = () => {
    if (waiting) return;
    waiting = setTimeout(() => {
      waiting = 0;
      const start = performance.now();
      run();
      // A page that changes all the time gives this a twentieth of its time at most.
      pause = Math.max(120, (performance.now() - start) * 20);
    }, pause);
  };
  const begin = () => {
    run();
    new MutationObserver(soon).observe(document, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin);
  else begin();
})(__PART__);
