// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { call } from "../../lib/ipc";
import { capture, phrases } from "./audio";
import { insert, Microphone } from "./Microphone";

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("./audio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./audio")>()),
  capture: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("uses the current caret and leaves typed words and selections intact", () => {
  const box = document.createElement("textarea");
  box.value = "Today outside";
  box.setSelectionRange(0, 5);
  insert(box, "we walked");
  expect(box.value).toBe("Today we walked outside");
  insert(box, "together");
  expect(box.value).toBe("Today we walked together outside");
});

it("keeps silence out and sends separate phrases on pauses", () => {
  const emit = vi.fn();
  const input = phrases(emit, vi.fn());
  for (let i = 0; i < 100; i++) input.push(new Int16Array(1024));
  input.flush();
  expect(emit).not.toHaveBeenCalled();
  for (let n = 0; n < 2; n++) {
    for (let i = 0; i < 12; i++) input.push(new Int16Array(1024).fill(i < 3 ? 1200 : 0));
  }
  expect(emit).toHaveBeenCalledTimes(2);
});

function mount() {
  let box!: HTMLTextAreaElement;
  render(() => (
    <div class="cv-box">
      <textarea ref={box} />
      <Microphone box={() => box} />
    </div>
  ));
  vi.spyOn(box, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  return box;
}

it("releases the microphone on Escape and applies delayed words without sending", async () => {
  const box = mount();
  vi.mocked(call).mockResolvedValueOnce(true).mockResolvedValueOnce("flowers");
  fireEvent.click(screen.getByRole("button", { name: "Start dictation" }));
  await waitFor(() => expect(capture).toHaveBeenCalled());
  const input = vi.mocked(capture).mock.calls[0];
  if (!input) throw new Error("Missing microphone session");
  const [signal, push] = input;
  push(new Int16Array(1024).fill(1000));
  push(new Int16Array(1024).fill(1000));
  box.value = "garden";
  fireEvent.keyDown(box, { key: "Escape" });
  expect(signal.aborted).toBe(true);
  await waitFor(() => expect(box.value).toBe("garden flowers"));
  expect(call).toHaveBeenCalledTimes(2);
});

it("discards late words when the pane closes", async () => {
  const box = mount();
  let resolve!: (words: string) => void;
  const words = new Promise<string>((done) => {
    resolve = done;
  });
  vi.mocked(call).mockResolvedValueOnce(true).mockReturnValueOnce(words);
  fireEvent.click(screen.getByRole("button", { name: "Start dictation" }));
  await waitFor(() => expect(capture).toHaveBeenCalled());
  const input = vi.mocked(capture).mock.calls[0];
  if (!input) throw new Error("Missing microphone session");
  const [signal, push] = input;
  for (let i = 0; i < 12; i++) push(new Int16Array(1024).fill(i < 3 ? 1000 : 0));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  box.hidden = true;
  await waitFor(() => expect(signal.aborted).toBe(true));
  resolve("late");
  await words;
  expect(box.value).toBe("");
});

it("stops a stream that arrives after cancellation", async () => {
  const { capture: real } = await vi.importActual<typeof import("./audio")>("./audio");
  const stop = vi.fn();
  const signal = new AbortController();
  const devices = { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) };
  const previous = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
  try {
    const done = real(signal.signal, vi.fn(), vi.fn());
    signal.abort();
    await done;
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    if (previous) Object.defineProperty(navigator, "mediaDevices", previous);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
