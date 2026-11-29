import {
  SPEECH_ACCURATE_MODELS,
  SpeechRefused,
  type SpeechMode,
  type SpeechModelId,
  type SpeechStatus,
} from "@gram/contracts";

import type { Api } from "@/api/types";
import { accurateFits, combinedProgress, type ModelProgress } from "@/settings/voice-input-model";

import type { SpeechFetch } from "./fetch-state";
import { inOrder } from "./lifecycle";

type FetchApi = Pick<
  Api,
  "speechStatus" | "installSpeechModel" | "watchSpeechInstall" | "cancelSpeechInstall"
>;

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

/**
 * Starts each install in the lifecycle queue, one already under way (`busy`) being as good as
 * started, and only if the fetch is still wanted when its turn comes: Settings may have turned
 * voice input off, and deleted the models, while this waited behind it. Answers whether it did.
 */
export const startInstallsIfWanted = (
  api: FetchApi,
  models: readonly SpeechModelId[],
  wanted: () => boolean,
): Promise<boolean> => {
  let started = false;
  return inOrder(async () => {
    if (!wanted()) return;
    started = true;
    for (const id of models)
      await api.installSpeechModel(id).catch((error: unknown) => {
        if (!(error instanceof SpeechRefused && error.reason === "busy")) throw error;
      });
  }).then(() => started);
};

const followUntilInstalledFailedOrStopped = (
  api: FetchApi,
  models: readonly SpeechModelId[],
  signal: AbortSignal,
  onProgress: (progress: ModelProgress) => void,
): Promise<ModelProgress> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return resolve({ kind: "absent", totalBytes: 0 });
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
 * whether or not the Accurate models made it; otherwise where it stopped. Nothing is installed
 * once `signal` aborts or `wanted` says no (voice input turned off meanwhile).
 */
export const fetchForFirstUse = async (
  api: FetchApi,
  plan: { readonly model?: SpeechModelId; readonly accurate: readonly SpeechModelId[] },
  signal: AbortSignal,
  onFetch: (fetch: SpeechFetch) => void,
  wanted: () => boolean = () => true,
): Promise<void> => {
  const stage = async (
    name: "model" | "accurate",
    models: readonly SpeechModelId[],
  ): Promise<ModelProgress> => {
    const go = () => !signal.aborted && wanted();
    if (!(await startInstallsIfWanted(api, models, go))) return { kind: "absent", totalBytes: 0 };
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
