// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError, call } from "../../lib/ipc";
import { normalizeDictation } from "../../lib/prefs/dictation";
import { ToastHost } from "../../ui";
import { capture, phrases } from "./audio";
import { insert, untilTypingStops } from "./insert";
import { Microphone } from "./Microphone";

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
  on: vi.fn(async () => () => {}),
}));
vi.mock("./audio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./audio")>()),
  capture: vi.fn(),
}));

const LOUD = new Int16Array(1024).fill(1200);
const QUIET = new Int16Array(1024);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("writing words into a box", () => {
  const write = (value: string, from: number, to: number, ...words: string[]) => {
    const box = document.createElement("textarea");
    box.value = value;
    box.setSelectionRange(from, to);
    for (const said of words) insert(box, said);
    return box;
  };

  it("goes on at the caret and replaces nothing that is selected", () => {
    const box = write("Today outside", 0, 5, "we walked", "together");
    expect(box.value).toBe("Today we walked together outside");
    expect(box.selectionStart).toBe("Today we walked together".length);
  });

  it("puts spaces only where they belong", () => {
    expect(write("(", 1, 1, "like this").value).toBe("(like this");
    expect(write("Yes", 3, 3, ", please").value).toBe("Yes, please");
    expect(write("Look:\n", 6, 6, "a boat").value).toBe("Look:\na boat");
    expect(write("今日は", 3, 3, "いい天気").value).toBe("今日はいい天気");
  });

  it("waits until nobody is typing", async () => {
    vi.useFakeTimers();
    const box = document.createElement("textarea");
    const quiet = untilTypingStops(box, new AbortController().signal);
    const done = vi.fn();
    fireEvent.keyDown(box, { key: "g" });
    void quiet().then(done);
    await vi.advanceTimersByTimeAsync(400);
    fireEvent.keyDown(box, { key: "a" });
    await vi.advanceTimersByTimeAsync(400);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(done).toHaveBeenCalled();
  });
});

describe("cutting sound into phrases", () => {
  it("leaves silence out and cuts at pauses", () => {
    const emit = vi.fn();
    const sound = phrases(emit, vi.fn());
    for (let i = 0; i < 100; i++) sound.push(QUIET);
    sound.flush();
    expect(emit).not.toHaveBeenCalled();
    for (let i = 0; i < 24; i++) sound.push(i % 12 < 3 ? LOUD : QUIET);
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("never lets a phrase grow past eight seconds", () => {
    const emit = vi.fn();
    const sound = phrases(emit, vi.fn());
    for (let i = 0; i < 300; i++) sound.push(LOUD);
    expect(emit).toHaveBeenCalledTimes(2);
    for (const [audio] of emit.mock.calls) expect(audio.length).toBeLessThanOrEqual(129_024);
  });
});

describe("the microphone in a message box", () => {
  /** What the core answers. `text` may wait. */
  let core: { model: boolean; seen: boolean; text: () => Promise<string> };
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    core = { model: true, seen: true, text: async () => "flowers" };
    vi.mocked(call).mockImplementation((async (command: string) => {
      if (command === "dictation_model") return core.model;
      if (command === "frame_seen") return core.seen;
      if (command === "dictation_text") return core.text();
      return null;
    }) as typeof call);
  });
  const sent = (command: string) =>
    vi.mocked(call).mock.calls.filter(([name]) => (name as string) === command);

  function mount() {
    let box!: HTMLTextAreaElement;
    const [message, setMessage] = createSignal("one");
    render(() => (
      <>
        <div class="cv-box">
          <textarea ref={box} />
          <Microphone box={() => box} message={message} />
        </div>
        <ToastHost />
      </>
    ));
    vi.spyOn(box, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    return { box, setMessage };
  }
  const button = () => screen.getByRole("button", { name: /Dictate|Stop dictation|last words/ });

  async function start() {
    const mounted = mount();
    fireEvent.click(button());
    await waitFor(() => expect(button().getAttribute("aria-label")).toBe("Stop dictation"));
    const [signal, push, lost] = vi.mocked(capture).mock.calls[0] as Parameters<typeof capture>;
    const say = () => {
      for (let i = 0; i < 12; i++) push(i < 3 ? LOUD : QUIET);
    };
    return { ...mounted, signal, push, lost, say };
  }

  it("turns off on Escape and still writes the last words, without sending", async () => {
    const { box, signal, push } = await start();
    push(LOUD);
    push(LOUD);
    box.value = "garden";
    fireEvent.keyDown(box, { key: "Escape" });
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(box.value).toBe("garden flowers"));
    await waitFor(() => expect(button().getAttribute("aria-label")).toBe("Dictate"));
    expect(new Set(vi.mocked(call).mock.calls.map(([name]) => name))).toEqual(
      new Set(["dictation_model", "dictation_text"]),
    );
  });

  it("keeps listening from one phrase to the next", async () => {
    const { box, signal, say } = await start();
    say();
    await waitFor(() => expect(box.value).toBe("flowers"));
    say();
    await waitFor(() => expect(box.value).toBe("flowers flowers"));
    expect(signal.aborted).toBe(false);
  });

  it("drops late words when the pane closes or another message is opened", async () => {
    for (const leave of ["pane", "message"]) {
      let answer!: (words: string) => void;
      core.text = () => new Promise((done) => (answer = done));
      const { box, setMessage, signal, say } = await start();
      say();
      await waitFor(() => expect(sent("dictation_text")).toHaveLength(1));
      if (leave === "pane") box.hidden = true;
      else setMessage("two");
      await waitFor(() => expect(signal.aborted).toBe(true));
      answer("late");
      await Promise.resolve();
      await Promise.resolve();
      expect(box.value).toBe("");
      cleanup();
      vi.mocked(call).mockClear();
      vi.mocked(capture).mockClear();
    }
  });

  it("turns off when the window is minimized, and after two minutes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = await start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(first.signal.aborted).toBe(false);
    core.seen = false;
    await vi.advanceTimersByTimeAsync(1_100);
    expect(first.signal.aborted).toBe(true);
    cleanup();
    vi.mocked(capture).mockClear();
    core.seen = true;
    const second = await start();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(second.signal.aborted).toBe(true);
  });

  it("says when nothing was heard", async () => {
    await start();
    fireEvent.click(button());
    expect(await screen.findByText(/No speech was heard/)).toBeTruthy();
  });

  it("keeps what was said when the microphone is unplugged", async () => {
    const { box, push, lost } = await start();
    push(LOUD);
    push(LOUD);
    lost();
    expect(await screen.findByText(/was disconnected/)).toBeTruthy();
    await waitFor(() => expect(box.value).toBe("flowers"));
  });

  it.each([
    ["NotFoundError", /No microphone found/],
    ["NotAllowedError", /Privacy & security, then Microphone/],
    ["NotReadableError", /Close other apps/],
  ])("explains %s", async (name, words) => {
    vi.mocked(capture).mockRejectedValue(new DOMException("", name));
    mount();
    fireEvent.click(button());
    expect(await screen.findByText(words)).toBeTruthy();
    expect(button().getAttribute("aria-label")).toBe("Dictate");
  });

  it("says why the model cannot be used", async () => {
    core.text = () => Promise.reject(new AppError("invalid", "The speech model is damaged."));
    const { signal, say } = await start();
    say();
    expect(await screen.findByText("The speech model is damaged.")).toBeTruthy();
    expect(signal.aborted).toBe(true);
  });

  it("asks before it downloads, and calls the download off", async () => {
    core.model = false;
    mount();
    fireEvent.click(button());
    const yes = await screen.findByRole("button", { name: "Download" });
    expect(screen.getByText(/60 MB, comes from Hugging Face/)).toBeTruthy();
    expect(sent("dictation_download")).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(yes);
    await waitFor(() => expect(sent("dictation_download")).toHaveLength(1));
    cleanup();
    expect(sent("dictation_cancel")[0]?.[1]).toEqual(sent("dictation_download")[0]?.[1]);
  });
});

it("stops a microphone that opens after it was called off", async () => {
  const { capture: real } = await vi.importActual<typeof import("./audio")>("./audio");
  const stop = vi.fn();
  const session = new AbortController();
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
  });
  const done = real(session.signal, vi.fn(), vi.fn());
  session.abort();
  await done;
  vi.unstubAllGlobals();
  expect(stop).toHaveBeenCalledOnce();
});

it("repairs saved choices", () => {
  expect(normalizeDictation({ on: false, language: "fr" })).toEqual({ on: false, language: "fr" });
  expect(normalizeDictation({ language: "xx" })).toEqual({ on: true, language: "auto" });
});
