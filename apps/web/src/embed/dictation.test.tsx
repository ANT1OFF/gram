// @vitest-environment happy-dom
import {
  SPEECH_FRAME_SAMPLES,
  type SpeechModelAnswer,
  type SpeechModels,
  SpeechRefused,
} from "@gram/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { MockSpeechStore } from "@/api/mock-speech";
import { MockSpeechBridge } from "@/api/mock-speech-bridge";
import { microphone, PRE_ROLL_FRAMES } from "@/dictation/capture";
import { useServerSettings } from "@/settings-sync/store";

import { DEVICE_VOICE_KEY } from "./device-voice";
import { PromptDictation, VoiceSettings } from "./dictation";
import { EMPTY_SHELL, useEmbedShell } from "./store";

const TRANSCRIPT = "Refactor this";
const VOICE = { app: "Example", elsewhere: "Dictation is in Example's Mac app." };

const answer = (made: ReturnType<MockSpeechStore["status"]>): Promise<SpeechModelAnswer> =>
  made.then(
    (status) => ({ ok: true, status }),
    (error: unknown) => {
      if (!(error instanceof SpeechRefused)) throw error;
      const { model, reason, message } = error;
      return { ok: false, error: { _tag: "SpeechRefused", model, reason, message } };
    },
  );

const asShell = (store: MockSpeechStore): SpeechModels => {
  type Id = Parameters<MockSpeechStore["status"]>[0];
  return {
    status: (id) => answer(store.status(id as Id)),
    install: (id) => answer(store.install(id as Id)),
    cancel: (id) => answer(store.cancel(id as Id)),
    remove: (id) => answer(store.remove(id as Id)),
    watch: (id, told) => {
      const ending = new AbortController();
      void (async () => {
        for await (const status of store.watch(id as Id, ending.signal)) told({ ok: true, status });
      })();
      return () => ending.abort();
    },
  };
};

const inTheApp = () => {
  const store = new MockSpeechStore();
  store.stepMs = 1;
  const speech = Object.assign(new MockSpeechBridge(), { models: asShell(store) });
  speech.script = TRANSCRIPT;
  Object.assign(window, { gramHostedSite: { speech } });
  return { store, speech };
};

const sent = vi.fn();
function Box() {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("Fix it");
  const [under, setUnder] = useState<HTMLElement | null>(null);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        sent(text);
      }}
    >
      <textarea
        ref={field}
        aria-label="Message"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") sent(text);
        }}
      />
      <PromptDictation field={field} value={text} onValue={setText} under={under} voice={VOICE} />
      <button type="submit">Send</button>
      <div ref={setUnder} />
    </form>
  );
}

// What the box loads on first use, so no test waits for a busy machine to read it.
beforeAll(() =>
  Promise.all([import("@/dictation/dictation-fetch"), import("@/dictation/model-fetch")]),
);

beforeEach(() => {
  localStorage.clear();
  sent.mockClear();
  vi.spyOn(microphone, "start").mockImplementation(async (heard) => {
    // The mock bridge hears one word per two frames. Deliver both words in the pre-roll.
    for (let i = 0; i < PRE_ROLL_FRAMES; i++) heard(new Float32Array(SPEECH_FRAME_SAMPLES));
    return { flush: async () => {}, stop: () => {} };
  });
  // happy-dom drops the ports a window message carries.
  vi.spyOn(window, "postMessage").mockImplementation(((data: unknown, _to: string, ports: []) => {
    window.dispatchEvent(Object.assign(new MessageEvent("message", { data }), { ports }));
  }) as typeof window.postMessage);
  vi.spyOn(microphone, "warm").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEmbedShell.setState(EMPTY_SHELL);
  useServerSettings.setState({ settings: undefined });
  Reflect.deleteProperty(window, "gramHostedSite");
});

const listening = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Start dictation" }));
  await screen.findByRole("button", { name: "Stop dictation" });
  await screen.findByText(TRANSCRIPT);
};
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

it("draws nothing in a browser", () => {
  render(<Box />);
  expect(screen.queryByTestId("dictation-button")).toBeNull();
});

it("puts the words in the app's own box as a draft, and sends nothing", async () => {
  inTheApp().store.preinstall();
  render(<Box />);
  await listening();
  expect(box().value).toBe("Fix it");
  fireEvent.click(screen.getByRole("button", { name: "Stop dictation" }));
  await screen.findByDisplayValue(`Fix it ${TRANSCRIPT}`);
  expect(sent).not.toHaveBeenCalled();
});

it("finishes a dictation on Enter or Send first, so no word is left behind", async () => {
  inTheApp().store.preinstall();
  render(<Box />);
  await listening();
  fireEvent.keyDown(box(), { key: "Enter" });
  // The transcript arrives before the form's Enter handler sees that dictation is idle.
  await screen.findByRole("button", { name: "Start dictation" });
  await act(async () => {});
  const draft = `Fix it ${TRANSCRIPT}`;
  expect(box().value).toBe(draft);
  expect(sent).not.toHaveBeenCalled();
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(sent).toHaveBeenCalledOnce();
  expect(sent).toHaveBeenCalledWith(draft);

  await listening();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Start dictation" });
  expect(sent).toHaveBeenCalledOnce();
});

it("throws the words away on Escape, from anywhere in the box", async () => {
  inTheApp().store.preinstall();
  render(<Box />);
  await listening();
  fireEvent.keyDown(screen.getByRole("button", { name: "Stop dictation" }), { key: "Escape" });
  await screen.findByRole("button", { name: "Start dictation" });
  expect(box().value).toBe("Fix it");
});

it("starts on a press that comes as soon as the button is drawn, on a busy machine", async () => {
  inTheApp().store.preinstall();
  let pressed = false;
  const drawn = new MutationObserver(() => {
    const button = screen.queryByRole("button", { name: "Start dictation" });
    if (pressed || button === null) return;
    pressed = true;
    // React hasn't run the effects of the commit that drew the button yet.
    fireEvent.click(button);
  });
  drawn.observe(document.body, { childList: true, subtree: true });
  render(<Box />);
  await screen.findByText(TRANSCRIPT);
  drawn.disconnect();
  fireEvent.click(await screen.findByRole("button", { name: "Stop dictation" }));
  await screen.findByDisplayValue(`Fix it ${TRANSCRIPT}`);
});

it("has the app ask before the first download, and starts none on a no", async () => {
  const { store, speech } = inTheApp();
  const install = vi.spyOn(store, "install");
  const ask = vi.fn(async () => "none" as const);
  Object.assign(speech.models, { ask });
  render(<Box />);
  fireEvent.click(await screen.findByRole("button", { name: "Start dictation" }));
  await waitFor(() => expect(ask).toHaveBeenCalledOnce());
  await act(async () => {});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(install).not.toHaveBeenCalled();
});

it("says in the app's name that the microphone is off", async () => {
  const { store, speech } = inTheApp();
  store.preinstall();
  speech.access = "denied";
  render(<Box />);
  fireEvent.click(await screen.findByRole("button", { name: "Start dictation" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Dictation: Microphone access is off for Example.",
  );
});

it("shows the voice settings with no server, kept in this browser", async () => {
  inTheApp().store.preinstall();
  render(<VoiceSettings voice={VOICE} />);
  fireEvent.click(await screen.findByRole("switch", { name: "Keep microphone ready" }));
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(DEVICE_VOICE_KEY) ?? "{}")).toEqual({
      keepMicrophoneReady: true,
    }),
  );
  expect(document.body.textContent).not.toContain("Gram");
});
