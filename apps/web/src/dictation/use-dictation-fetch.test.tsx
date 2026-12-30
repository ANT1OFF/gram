// @vitest-environment happy-dom
import {
  DEFAULT_SETTINGS,
  DEFAULT_SPEECH_MODEL,
  type DesktopSpeech,
  SPEECH_ACCURATE_MODELS,
  type SpeechModels,
  type SpeechModelsAnswer,
  type SpeechModelsRequest,
} from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import { createMockApi } from "@/api/mock";
import { useServerSettings } from "@/settings-sync/store";

import { microphone } from "./capture";
import { useDictation } from "./use-dictation";

const setup = (voice: { readonly mode: "live" | "accurate" } = { mode: "live" }) => {
  const api = createMockApi({ speed: 0, autoplay: false, persist: false });
  api.speech.stepMs = 1;
  window.gramMock = api;
  useServerSettings.setState({
    settings: { ...DEFAULT_SETTINGS, voice },
  });
  const install = vi.spyOn(api, "installSpeechModel");
  const lookups = vi.spyOn(api, "speechStatus");
  const queries = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <ApiProvider api={api}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  const hook = renderHook(() => useDictation(() => undefined), { wrapper });
  /** Starts provisionally, as a key held alone does, and waits for its preflight to answer. */
  const startProvisionally = async () => {
    const from = lookups.mock.results.length;
    act(() => hook.result.current.startProvisionally());
    await preflightAnswered(lookups, from);
  };
  return { api, install, hook, startProvisionally };
};

/** Waits for the start's preflight: its lookup of every stop's model, each answered. */
const preflightAnswered = async (
  lookups: { mock: { results: { value: unknown }[] } },
  from: number,
) => {
  await vi.waitFor(() => expect(lookups.mock.results.length).toBeGreaterThanOrEqual(from + 3));
  await act(async () => {
    await Promise.all(lookups.mock.results.map((result) => result.value));
  });
};

afterEach(() => {
  cleanup();
  delete window.gramMock;
  useServerSettings.setState({ settings: undefined });
});

/** The page of a hosted site, whose app asks the person itself and answers `said`. */
const onHostedSite = (mode: "live" | "accurate", said: SpeechModelsAnswer) => {
  const made = setup({ mode });
  const ask = vi.fn(async (_request: SpeechModelsRequest) => said);
  const letGo = new Set<() => void>();
  const bridge = made.api.speechBridge;
  const speech: DesktopSpeech = {
    open: (request) => bridge.open(request),
    prewarm: (model, performance) => bridge.prewarm(model, performance),
    microphoneAccess: () => bridge.microphoneAccess(),
    requestMicrophoneAccess: () => bridge.requestMicrophoneAccess(),
    openMicrophoneSettings: () => bridge.openMicrophoneSettings(),
    models: { ask } as unknown as SpeechModels,
    onLetGo: (told) => {
      letGo.add(told);
      return () => letGo.delete(told);
    },
  };
  Object.assign(window, { gramHostedSite: { speech } });
  made.hook.rerender();
  return { ...made, ask, letGo };
};

describe("a hosted site's dictation", () => {
  afterEach(() => Reflect.deleteProperty(window, "gramHostedSite"));

  const every = {
    to: "download",
    models: [DEFAULT_SPEECH_MODEL],
    optional: SPEECH_ACCURATE_MODELS,
  };

  it("has the app ask before the first download, and downloads nothing on a no", async () => {
    const { ask, install, hook } = onHostedSite("accurate", "none");
    act(() => hook.result.current.toggle());
    await waitFor(() => expect(ask).toHaveBeenCalledExactlyOnceWith(every));
    await act(async () => {});
    expect(install).not.toHaveBeenCalled();
    expect(hook.result.current.fetch).toBeUndefined();
  });

  it("has it asked for a held key too, only once the hold is one", async () => {
    const { ask, install, hook, startProvisionally } = onHostedSite("accurate", "none");
    await startProvisionally();
    expect(ask).not.toHaveBeenCalled();
    act(() => hook.result.current.confirm());
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(install).not.toHaveBeenCalled();
  });

  it("fetches Live alone when that is chosen, and keeps to it", async () => {
    const { install, hook } = onHostedSite("accurate", "models");
    act(() => hook.result.current.toggle());
    await waitFor(() => expect(hook.result.current.fetch).toEqual({ stage: "ready" }));
    expect(install.mock.calls.map(([id]) => id)).toEqual([DEFAULT_SPEECH_MODEL]);
    expect(useServerSettings.getState().settings?.voice?.mode).toBe("live");
  });

  it("fetches both when both are chosen", async () => {
    const { install, hook } = onHostedSite("accurate", "all");
    act(() => hook.result.current.toggle());
    await waitFor(() =>
      expect(install.mock.calls.map(([id]) => id)).toEqual([
        DEFAULT_SPEECH_MODEL,
        ...SPEECH_ACCURATE_MODELS,
      ]),
    );
  });

  it("lets the microphone go when the app says so, with no composer left on the page", async () => {
    const { hook, letGo } = onHostedSite("live", "all");
    const released = vi.spyOn(microphone, "letGo");
    hook.unmount();
    expect(letGo.size).toBe(1);
    for (const told of letGo) told();
    expect(released).toHaveBeenCalledOnce();
    released.mockRestore();
  });

  it("leaves the microphone alone on a composer's focus, which is no press", async () => {
    const { api, hook } = setup();
    const ready = vi.spyOn(microphone, "ready").mockImplementation(() => undefined);
    const access = vi.spyOn(api.speechBridge, "microphoneAccess");
    act(() =>
      useServerSettings.setState({
        settings: { ...DEFAULT_SETTINGS, voice: { mode: "live", keepMicrophoneReady: true } },
      }),
    );
    act(() => hook.result.current.prewarm());
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());

    Object.assign(window, { gramHostedSite: { speech: api.speechBridge } });
    try {
      access.mockClear();
      act(() => hook.result.current.prewarm());
      expect(access).not.toHaveBeenCalled();
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(window, "gramHostedSite");
      ready.mockRestore();
    }
  });
});

describe("dictation used before its model is here", () => {
  it("holds a provisional start open until the hold confirms it, then fetches the model", async () => {
    const { install, hook, startProvisionally } = setup();
    await startProvisionally();
    // A key held alone confirms only while dictation is active, so the start stays active.
    expect(hook.result.current.active).toBe(true);
    expect(install).not.toHaveBeenCalled();
    act(() => hook.result.current.confirm());
    expect(hook.result.current.state).toEqual({ phase: "idle" });
    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    await waitFor(() => expect(hook.result.current.fetch).toEqual({ stage: "ready" }));
  });

  it("downloads nothing for a tap, or a press let go of as part of a shortcut", async () => {
    const { install, hook, startProvisionally } = setup();
    await startProvisionally();
    act(() => hook.result.current.cancel());
    expect(hook.result.current.active).toBe(false);
    await startProvisionally();
    act(() => hook.result.current.stop());
    expect(hook.result.current.active).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(hook.result.current.fetch).toBeUndefined();
  });

  it("fetches at once for the mic button, a confirmed start", async () => {
    const { install, hook } = setup();
    act(() => hook.result.current.toggle());
    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    expect(hook.result.current.state).toEqual({ phase: "idle" });
    await waitFor(() => expect(hook.result.current.fetch).toEqual({ stage: "ready" }));
  });

  it("takes up Accurate models that failed at the next press, dictating Live meanwhile", async () => {
    const { api, install, hook } = setup({ mode: "accurate" });
    let failed = false;
    install.mockImplementation(async (id) => {
      if (!failed && SPEECH_ACCURATE_MODELS.includes(id)) {
        failed = true;
        api.speech.failNext = { reason: "network", message: "The connection dropped." };
      }
      return api.speech.install(id);
    });
    act(() => hook.result.current.toggle());
    await waitFor(() =>
      expect(hook.result.current.fetch).toMatchObject({
        stage: "accurate",
        progress: { kind: "failed" },
      }),
    );
    const before = install.mock.calls.length;
    act(() => hook.result.current.cancel());
    act(() => hook.result.current.toggle());
    await waitFor(() => expect(install.mock.calls.length).toBeGreaterThan(before));
    expect(install.mock.calls.slice(before).map(([id]) => id)).not.toContain(DEFAULT_SPEECH_MODEL);
    await waitFor(() => expect(hook.result.current.fetch).toEqual({ stage: "ready" }));
  });

  it("fetches nothing for a mic press cancelled before its lookups answer", async () => {
    const { api, install, hook } = setup();
    const lookups = vi.spyOn(api, "speechStatus");
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const real = api.speech.status.bind(api.speech);
    lookups.mockImplementation(async (id) => {
      await gate;
      return real(id);
    });
    act(() => hook.result.current.toggle());
    await vi.waitFor(() => expect(lookups).toHaveBeenCalled());
    act(() => hook.result.current.cancel());
    release();
    // The preflight looks up every stop's model in turn; all of them answered, it is over.
    await vi.waitFor(() => expect(lookups.mock.results.length).toBeGreaterThanOrEqual(3));
    await act(async () => {
      await Promise.all(lookups.mock.results.map((result) => result.value));
    });
    expect(install).not.toHaveBeenCalled();
    expect(hook.result.current.fetch).toBeUndefined();
    expect(hook.result.current.active).toBe(false);
  });

  it("fetches nothing for a mic press whose lookups answer after its composer has gone", async () => {
    const { api, install, hook } = setup();
    const lookups = vi.spyOn(api, "speechStatus");
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const real = api.speech.status.bind(api.speech);
    lookups.mockImplementation(async (id) => {
      await gate;
      return real(id);
    });
    act(() => hook.result.current.toggle());
    await vi.waitFor(() => expect(lookups).toHaveBeenCalled());
    hook.unmount();
    release();
    await vi.waitFor(() => expect(lookups.mock.results.length).toBeGreaterThanOrEqual(3));
    await act(async () => {
      await Promise.all(lookups.mock.results.map((result) => result.value));
    });
    expect(install).not.toHaveBeenCalled();
  });
});
