// Turns the sound of one document down. WebView2 can only mute a page, and Windows only knows
// one volume for all pages, so it is done where the sound is made. The page keeps seeing the
// volume it asked for. Returns whether every sound of this document can be reached.
(level, early) => {
  const name = "__nagiVolume";
  if (window[name]) return window[name](level);
  const media = HTMLMediaElement.prototype;
  const volume = Object.getOwnPropertyDescriptor(media, "volume");
  const { play } = media;
  /** What the page, or its own controls, asked for. */
  const asked = new WeakMap();
  /** Elements whose sound goes through an audio graph, which has a volume of its own. */
  const routed = new WeakSet();
  const known = new Set();
  const wanted = (el) => asked.get(el) * (routed.has(el) ? 1 : level);
  const apply = (el) => {
    if (!asked.has(el)) {
      asked.set(el, volume.get.call(el));
      known.add(new WeakRef(el));
    }
    if (Math.abs(volume.get.call(el) - wanted(el)) > 0.001) volume.set.call(el, wanted(el));
  };
  Object.defineProperty(media, "volume", {
    ...volume,
    get() {
      return asked.has(this) ? asked.get(this) : volume.get.call(this);
    },
    set(value) {
      const next = Number(value);
      // The browser says what is wrong with a number that is none.
      if (!(next >= 0 && next <= 1)) {
        volume.set.call(this, value);
        return;
      }
      apply(this);
      asked.set(this, next);
      volume.set.call(this, wanted(this));
    },
  });
  media.play = function () {
    apply(this);
    return play.call(this);
  };
  const heard = (e) => {
    const el = e.target;
    if (!(el instanceof HTMLMediaElement)) return;
    // The browser's own slider moves the real volume, past what the page can see.
    if (e.type === "volumechange" && asked.has(el)) {
      const now = volume.get.call(el);
      if (Math.abs(now - wanted(el)) > 0.001 && level > 0)
        asked.set(el, Math.min(1, now / (routed.has(el) ? 1 : level)));
    }
    apply(el);
  };
  const watch = (root) => {
    for (const type of ["loadstart", "play", "volumechange"])
      root.addEventListener(type, heard, true);
    for (const el of root.querySelectorAll("video, audio")) apply(el);
  };
  watch(document);
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function (options) {
    const root = attachShadow.call(this, options);
    watch(root);
    return root;
  };

  /** What stands between each audio graph and the speakers. */
  const gates = new WeakMap();
  const gains = new Set();
  if (window.AudioNode) {
    const { connect, disconnect } = AudioNode.prototype;
    const gate = (to) => {
      if (!(to instanceof AudioDestinationNode) || to.context instanceof OfflineAudioContext)
        return to;
      if (!gates.has(to)) {
        const gain = to.context.createGain();
        gain.gain.value = level;
        connect.call(gain, to);
        gates.set(to, gain);
        gains.add(new WeakRef(gain));
      }
      return gates.get(to);
    };
    AudioNode.prototype.connect = function (to, ...rest) {
      if (this instanceof MediaElementAudioSourceNode) {
        apply(this.mediaElement);
        routed.add(this.mediaElement);
        apply(this.mediaElement);
      }
      connect.call(this, gate(to), ...rest);
      return to instanceof AudioNode ? to : undefined;
    };
    AudioNode.prototype.disconnect = function (...args) {
      if (args[0] instanceof AudioDestinationNode && gates.has(args[0]))
        args[0] = gates.get(args[0]);
      return disconnect.apply(this, args);
    };
  }

  const each = (refs, work) => {
    for (const ref of refs) {
      const it = ref.deref();
      if (it) work(it);
      else refs.delete(ref);
    }
  };
  Object.defineProperty(window, name, {
    value: (next) => {
      level = next;
      each(known, apply);
      each(gains, (gain) => {
        // A step in the volume clicks. This is over in a few hundredths of a second.
        gain.gain.setTargetAtTime(level, gain.context.currentTime, 0.015);
      });
      if (early) return true;
      let playing = false;
      each(known, (el) => {
        playing ||= !el.paused;
      });
      each(gains, (gain) => {
        playing ||= gain.context.state === "running";
      });
      return playing;
    },
  });
  if (!early) {
    // What was here before: also inside parts of the page that draw themselves.
    for (const el of document.querySelectorAll("*")) if (el.shadowRoot) watch(el.shadowRoot);
  }
  return window[name](level);
};
