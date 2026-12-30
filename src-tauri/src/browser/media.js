// What a document plays, for the player in Nagi's sidebar. It stands in every document from its
// start, because WebView2 tells nobody what plays: a sound that is not part of the page can only
// be noticed as it begins, and only the page knows how to go to the next song. It takes nothing
// from the page and changes nothing in it until a button of the player is pressed.
(() => {
  const name = "__nagiMedia";
  if (window[name] || !window.HTMLMediaElement) return;
  /** What has begun to play here, the latest last. */
  let played = [];
  const note = (el) => {
    if (el instanceof HTMLMediaElement)
      played = [...played.filter((ref) => ref.deref() && ref.deref() !== el), new WeakRef(el)];
  };
  /** What the page does for the media keys, and where it says it is. */
  const does = new Map();
  let place = null;
  const hear = (proto, method, heard) => {
    const own = proto && Object.getOwnPropertyDescriptor(proto, method);
    if (!own) return;
    const value = new Proxy(own.value, {
      apply(target, self, args) {
        const result = Reflect.apply(target, self, args);
        try {
          heard(self, args);
        } catch {
          // Nothing of the page may fail because of the player.
        }
        return result;
      },
    });
    Object.defineProperty(proto, method, { ...own, value });
  };
  hear(HTMLMediaElement.prototype, "play", note);
  addEventListener("play", (e) => note(e.target), true);
  const media = window.MediaSession?.prototype;
  hear(media, "setActionHandler", (_, [action, run]) =>
    run ? does.set(action, run) : does.delete(action),
  );
  hear(media, "setPositionState", (_, [state]) => {
    place = state?.duration ? { ...state, since: performance.now() } : null;
  });

  const playing = (el) => !el.paused && !el.ended;
  /** Not the ping of a message, a film without sound, or the other side of a call. */
  const counts = (el) =>
    el && !el.muted && !el.srcObject && !el.error && (el.duration > 8 || el.duration === Infinity);
  const current = () => {
    const all = played.map((ref) => ref.deref()).filter(counts);
    return all.findLast(playing) ?? all.at(-1);
  };
  const where = (el) => {
    if (!place) return { at: el.currentTime, length: el.duration };
    const gone = playing(el) ? (performance.now() - place.since) / 1000 : 0;
    const at = (place.position ?? 0) + gone * (place.playbackRate ?? 1);
    return { at: Math.min(at, place.duration), length: place.duration };
  };
  const state = () => {
    const el = current();
    if (!el) return null;
    const { at, length } = where(el);
    const about = navigator.mediaSession?.metadata;
    return {
      playing: playing(el),
      at,
      // A broadcast has no end.
      length: Number.isFinite(length) ? length : null,
      title: String(about?.title ?? "").slice(0, 300),
      artist: String(about?.artist ?? "").slice(0, 300),
      next: does.has("nexttrack"),
      previous: does.has("previoustrack"),
      floats: el.videoWidth > 0 && document.pictureInPictureEnabled && !el.disablePictureInPicture,
      floating: document.pictureInPictureElement === el,
    };
  };
  const ACTIONS = { next: "nexttrack", previous: "previoustrack", seek: "seekto" };
  /** The way the page answers the media keys comes first, as in every browser. */
  const act = (what, to) => {
    const el = current();
    if (!el || (what === "pause" && !playing(el))) return;
    const action = ACTIONS[what] ?? what;
    const own = does.get(action);
    if (own) own(what === "seek" ? { action, seekTime: to, fastSeek: false } : { action });
    else if (what === "play") el.play()?.catch?.(() => {});
    else if (what === "pause") el.pause();
    else if (what === "seek") el.currentTime = to;
    else if (what === "float") {
      const out = document.pictureInPictureElement === el;
      (out ? document.exitPictureInPicture() : el.requestPictureInPicture()).catch(() => {});
    }
  };
  Object.defineProperty(window, name, {
    value: (what, to) => {
      try {
        if (what) act(what, to);
        return state();
      } catch {
        return null;
      }
    },
  });
})();
