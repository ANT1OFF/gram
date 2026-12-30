// @vitest-environment happy-dom
import {
  DEFAULT_SETTINGS,
  type SpeechModelsAnswer,
  type SpeechModelsRequest,
} from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { MockSpeechBridge } from "@/api/mock-speech-bridge";
import { onHostedSpeech, speechBridge, voiceAppName } from "@/dictation/speech-place";
import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";
import { renderWithApi } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";

import { VoiceInputSection } from "./voice-input-section";

const ELSEWHERE = "Dictation is in Example's Mac app.";

beforeEach(() => {
  useEmbedShell.setState({ mounted: true, voice: { app: "Example", elsewhere: ELSEWHERE } });
  useServerSettings.setState({ settings: DEFAULT_SETTINGS });
});

afterEach(() => {
  cleanup();
  useEmbedShell.setState(EMPTY_SHELL);
  Reflect.deleteProperty(window, "gramHostedSite");
  Reflect.deleteProperty(window, "gramMock");
});

const show = () => {
  const api = createMockApi({ speed: 0, autoplay: false, persist: false });
  renderWithApi(<VoiceInputSection />, api);
  return api;
};

const inTheApp = () => {
  const speech = new MockSpeechBridge();
  Object.assign(window, { gramHostedSite: { speech } });
  return speech;
};

describe("voice input in an embedding app", () => {
  it("in a browser, says where dictation is and offers nothing that can't work", () => {
    // The preview's stand-in server brings a stand-in speech process, which a browser hasn't.
    Object.assign(window, { gramMock: { speechBridge: new MockSpeechBridge() } });
    expect(speechBridge()).toBeUndefined();
    show();
    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("in its desktop app, has Gram's own rows in that app's name", async () => {
    const speech = inTheApp();
    expect(speechBridge()).toBe(speech);
    expect(onHostedSpeech()).toBe(true);
    expect(voiceAppName()).toBe("Example");
    show();
    expect(
      await screen.findByText("Allowed. Example listens only while you dictate."),
    ).toBeTruthy();
    expect(screen.getByText(/2 minutes after you dictate,/)).toBeTruthy();
    expect(screen.queryByText(ELSEWHERE)).toBeNull();
    expect(document.body.textContent).not.toContain("transcripts stay");
    // The companion that row is about isn't in an embedding app.
    expect(screen.queryByText("Read companion replies aloud")).toBeNull();
    expect(screen.getByTestId("voice-input-settings").textContent).not.toContain("Gram");
  });

  it("has the app ask before the models are deleted or downloaded, with no question of its own", async () => {
    const speech = inTheApp();
    const ask = vi.fn(async (_request: SpeechModelsRequest): Promise<SpeechModelsAnswer> => "none");
    Object.assign(speech, { models: { ask } });
    const api = show();
    const off = vi.spyOn(api, "removeSpeechModel");
    const toggle = await screen.findByRole("switch", { name: "Voice input" });
    fireEvent.click(toggle);
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(ask.mock.calls[0]![0]).toMatchObject({ to: "delete" });
    expect(ask.mock.calls[0]![0].models).toHaveLength(5);
    expect(screen.queryByRole("dialog")).toBeNull();
    ask.mockResolvedValue("unpressed");
    fireEvent.click(toggle);
    expect(await screen.findByText(/^Click it, or press Enter on it/)).toBeTruthy();
    expect(off).not.toHaveBeenCalled();
    ask.mockResolvedValue("all");
    fireEvent.click(toggle);
    await waitFor(() => expect(off).toHaveBeenCalledTimes(5));
  });
});
