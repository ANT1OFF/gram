import {
  SPEECH_ACCURATE_MODELS,
  SpeechRefused,
  type SpeechMode,
  type SpeechModelId,
  type SpeechStatus,
} from "@gram/contracts";

import type { Api } from "@/api/types";
import { accurateFits, combinedProgress, type ModelProgress } from "@/settings/voice-input-model";

import { inOrder } from "./lifecycle";

type FetchApi = Pick<
  Api,
  "speechStatus" | "installSpeechModel" | "watchSpeechInstall" | "cancelSpeechInstall"
>;

/**
 * Where a first use's fetch of the speech models stands, as the composer shows it: the streaming
 * model dictation needs (`model`), then the Accurate models, which only sharpen it (`accurate`).
 */
export type SpeechFetch =
  | {
      readonly stage: "model" | "accurate";
      readonly progress: Exclude<ModelProgress, { readonly kind: "ready" }>;
      /** The models this stage fetches, for Stop. */
      readonly models: readonly SpeechModelId[];
    }
  | { readonly stage: "ready" };

/** Whether `fetch` is downloading or checking now, as opposed to stopped, failed or done. */
export const fetchRunning = (fetch: SpeechFetch | undefined): boolean =>
  fetch !== undefined &&
  fetch.stage !== "ready" &&
  (fetch.progress.kind === "downloading" ||
    fetch.progress.kind === "verifying" ||
    fetch.progress.kind === "absent");

/**
 * What a first use fetches: the slider's model, then, where the mode is Accurate and this
 * computer has the memory for it, the Accurate models it lacks. Nothing when the model is there.
 */
export const firstUseModels = async (
  api: Pick<Api, "speechStatus">,
  model: SpeechModelId,
  mode: SpeechMode,
): Promise<{ readonly model?: SpeechModelId; readonly accurate: readonly SpeechModelId[] }> => {
  const status = await api.speechStatus(model);
  const wanted = mode === "accurate" && accurateFits(status) ? SPEECH_ACCURATE_MODELS : [];
  const accurate: SpeechModelId[] = [];
  for (const id of wanted)
    if ((await api.speechStatus(id)).installed === undefined) accurate.push(id);
  return status.installed === undefined ? { model, accurate } : { accurate };
};

const startInstallsUnlessBusy = (api: FetchApi, models: readonly SpeechModelId[]) =>
  inOrder(async () => {
    for (const id of models)
      await api.installSpeechModel(id).catch((error: unknown) => {
        if (!(error instanceof SpeechRefused && error.reason === "busy")) throw error;
      });
  });

const followUntilInstalledFailedOrStopped = (
  api: FetchApi,
  models: readonly SpeechModelId[],
  signal: AbortSignal,
  onProgress: (progress: ModelProgress) => void,
): Promise<ModelProgress> =>
  new Promise((resolve, reject) => {
    const watching = new AbortController();
    const settle = (end: () => void) => {
      watching.abort();
      end();
    };
    signal.addEventListener("abort", () =>
      settle(() => resolve({ kind: "absent", totalBytes: 0 })),
    );
    const latest = new Map<SpeechModelId, SpeechStatus>();
    let begun = false;
    const update = () => {
      if (latest.size < models.length) return;
      const progress = combinedProgress(models.map((id) => latest.get(id)!));
      if (progress.kind === "downloading" || progress.kind === "verifying") begun = true;
      onProgress(progress);
      const stopped = begun && (progress.kind === "paused" || progress.kind === "absent");
      if (progress.kind === "ready" || progress.kind === "failed" || stopped)
        settle(() => resolve(progress));
    };
    for (const id of models)
      void (async () => {
        for await (const status of api.watchSpeechInstall(id, watching.signal)) {
          latest.set(id, status);
          update();
        }
      })().catch((error: unknown) => {
        if (!watching.signal.aborted) settle(() => reject(error));
      });
  });

/**
 * A first use's fetch: the streaming model, then the Accurate models, each stage's progress
 * reported as it goes. Resolves with how it ended: `ready` with the streaming model installed,
 * whether or not the Accurate models made it; otherwise where it stopped.
 */
export const fetchForFirstUse = async (
  api: FetchApi,
  plan: { readonly model?: SpeechModelId; readonly accurate: readonly SpeechModelId[] },
  signal: AbortSignal,
  onFetch: (fetch: SpeechFetch) => void,
): Promise<void> => {
  const stage = async (name: "model" | "accurate", models: readonly SpeechModelId[]) => {
    await startInstallsUnlessBusy(api, models);
    return followUntilInstalledFailedOrStopped(api, models, signal, (progress) => {
      if (progress.kind !== "ready" && !signal.aborted) onFetch({ stage: name, progress, models });
    });
  };
  if (plan.model !== undefined) {
    const ended = await stage("model", [plan.model]);
    if (ended.kind !== "ready" || signal.aborted) return;
    onFetch({ stage: "ready" });
  }
  if (plan.accurate.length === 0) return;
  const ended = await stage("accurate", plan.accurate);
  if (!signal.aborted && ended.kind === "ready") onFetch({ stage: "ready" });
};

/** Stops a fetch's downloads, keeping what arrived for the next one to resume from. */
export const stopFetch = (api: FetchApi, models: readonly SpeechModelId[]): Promise<void> =>
  inOrder(async () => {
    for (const id of models) await api.cancelSpeechInstall(id);
  });
