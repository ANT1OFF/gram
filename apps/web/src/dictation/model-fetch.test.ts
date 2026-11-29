import { DEFAULT_SPEECH_MODEL, SPEECH_ACCURATE_MODELS } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { createSpeechMock } from "@/api/speech/mock";

import type { SpeechFetch } from "./fetch-state";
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
});
