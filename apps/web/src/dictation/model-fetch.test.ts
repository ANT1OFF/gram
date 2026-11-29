import { DEFAULT_SPEECH_MODEL, SPEECH_ACCURATE_MODELS, SpeechRefused } from "@gram/contracts";
import { describe, expect, it, vi } from "vitest";

import { createSpeechMock } from "@/api/speech/mock";

import { accurateStalled, fetchRunning, type SpeechFetch } from "./fetch-state";
import { inOrder } from "./lifecycle";
import { fetchForFirstUse, firstUseModels, stopFetch } from "./model-fetch";

const fastMock = () => {
  const api = createSpeechMock();
  api.speech.stepMs = 1;
  return api;
};

const installed = async (api: ReturnType<typeof createSpeechMock>, id: string) =>
  (await api.speechStatus(id as typeof DEFAULT_SPEECH_MODEL)).installed !== undefined;

describe("a first use's fetch", () => {
  it("plans nothing where the models are already here, and only the streaming model in Live", async () => {
    const api = fastMock();
    expect(await firstUseModels(api, DEFAULT_SPEECH_MODEL, "live")).toEqual({
      model: DEFAULT_SPEECH_MODEL,
      accurate: [],
    });
    api.speech.preinstall();
    for (const id of SPEECH_ACCURATE_MODELS) api.speech.preinstall(id);
    expect(await firstUseModels(api, DEFAULT_SPEECH_MODEL, "accurate")).toEqual({ accurate: [] });
  });

  it("fetches the streaming model first, says it is ready, then the Accurate models", async () => {
    const api = fastMock();
    const plan = await firstUseModels(api, DEFAULT_SPEECH_MODEL, "accurate");
    expect(plan).toEqual({ model: DEFAULT_SPEECH_MODEL, accurate: SPEECH_ACCURATE_MODELS });
    const seen: SpeechFetch[] = [];
    await fetchForFirstUse(api, plan, new AbortController().signal, (fetch) => {
      seen.push(fetch);
    });
    const stages = seen.map((fetch) => fetch.stage).filter((stage, i, all) => stage !== all[i - 1]);
    expect(stages).toEqual(["model", "ready", "accurate", "ready"]);
    // Nothing of the Accurate stage started before the streaming model was in.
    const firstAccurate = seen.findIndex((fetch) => fetch.stage === "accurate");
    expect(seen.slice(0, firstAccurate).some((fetch) => fetch.stage === "ready")).toBe(true);
    expect(await installed(api, DEFAULT_SPEECH_MODEL)).toBe(true);
    for (const id of SPEECH_ACCURATE_MODELS) expect(await installed(api, id)).toBe(true);
  });

  it("ends on Stop with what arrived kept, and the next fetch goes on from there", async () => {
    const api = createSpeechMock();
    api.speech.stepMs = 20;
    const plan = { model: DEFAULT_SPEECH_MODEL, accurate: [] };
    const abort = new AbortController();
    let last: SpeechFetch | undefined;
    let stopping: Promise<void> | undefined;
    await fetchForFirstUse(api, plan, abort.signal, (fetch) => {
      last = fetch;
      if (
        stopping === undefined &&
        fetch.stage === "model" &&
        fetch.progress.kind === "downloading"
      ) {
        abort.abort();
        stopping = stopFetch(api, fetch.models);
      }
    });
    await stopping;
    expect(last?.stage).toBe("model");
    expect(await installed(api, DEFAULT_SPEECH_MODEL)).toBe(false);
    const kept = (await api.speechStatus(DEFAULT_SPEECH_MODEL)).install;
    expect(kept).toMatchObject({ state: "idle", resumableBytes: expect.any(Number) });

    api.speech.stepMs = 1;
    const seen: SpeechFetch[] = [];
    await fetchForFirstUse(api, plan, new AbortController().signal, (fetch) => {
      seen.push(fetch);
    });
    expect(seen.at(-1)).toEqual({ stage: "ready" });
    expect(await installed(api, DEFAULT_SPEECH_MODEL)).toBe(true);
  });

  it("ends on a failure with its reason, nothing installed", async () => {
    const api = fastMock();
    api.speech.failNext = { reason: "network", message: "The connection dropped." };
    const seen: SpeechFetch[] = [];
    await fetchForFirstUse(
      api,
      { model: DEFAULT_SPEECH_MODEL, accurate: [] },
      new AbortController().signal,
      (fetch) => {
        seen.push(fetch);
      },
    );
    expect(seen.at(-1)).toMatchObject({
      stage: "model",
      progress: { kind: "failed", reason: "network" },
    });
    expect(await installed(api, DEFAULT_SPEECH_MODEL)).toBe(false);
  });

  it("installs nothing when voice input is turned off, or the fetch dropped, while it waited its turn", async () => {
    for (const how of ["turned off", "dropped"] as const) {
      const api = fastMock();
      const install = vi.spyOn(api, "installSpeechModel");
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      let on = true;
      // Settings' turn-off is under way: it deletes the models, then saves the switch off.
      const turningOff = inOrder(async () => {
        await gate;
        on = false;
      });
      const abort = new AbortController();
      const seen: SpeechFetch[] = [];
      const fetching = fetchForFirstUse(
        api,
        { model: DEFAULT_SPEECH_MODEL, accurate: [] },
        abort.signal,
        (fetch) => {
          seen.push(fetch);
        },
        () => how === "dropped" || on,
      );
      if (how === "dropped") abort.abort();
      release();
      await turningOff;
      await fetching;
      expect(install, how).not.toHaveBeenCalled();
      expect(seen, how).toEqual([]);
      expect(await installed(api, DEFAULT_SPEECH_MODEL)).toBe(false);
    }
  });

  it("says so rather than waiting, when a sibling variant downloads or the model is being removed", async () => {
    const api = fastMock();
    vi.spyOn(api, "installSpeechModel").mockRejectedValue(
      new SpeechRefused({
        model: DEFAULT_SPEECH_MODEL,
        reason: "busy",
        message: "Another variant of the speech model is downloading. Pause it first.",
      }),
    );
    const seen: SpeechFetch[] = [];
    await fetchForFirstUse(
      api,
      { model: DEFAULT_SPEECH_MODEL, accurate: [] },
      new AbortController().signal,
      (fetch) => {
        seen.push(fetch);
      },
    );
    expect(seen).toEqual([
      {
        stage: "model",
        progress: {
          kind: "busy",
          message: "Another variant of the speech model is downloading. Pause it first.",
        },
        models: [DEFAULT_SPEECH_MODEL],
      },
    ]);
  });

  it("ends when an install is stopped before its first progress, and the mic takes it up again", async () => {
    const api = fastMock();
    vi.spyOn(api, "installSpeechModel").mockImplementation(async (id) => {
      await api.speech.install(id);
      return api.speech.cancel(id);
    });
    const seen: SpeechFetch[] = [];
    await fetchForFirstUse(
      api,
      { accurate: SPEECH_ACCURATE_MODELS },
      new AbortController().signal,
      (fetch) => {
        seen.push(fetch);
      },
    );
    const last = seen.at(-1);
    expect(last).toMatchObject({ stage: "accurate" });
    expect(fetchRunning(last)).toBe(false);
    expect(accurateStalled(last)).toBe(true);
  });
});
