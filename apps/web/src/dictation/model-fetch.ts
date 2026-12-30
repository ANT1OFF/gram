import {
  SPEECH_ACCURATE_MODELS,
  SpeechRefused,
  type SpeechMode,
  type SpeechModelId,
  type SpeechModels,
  type SpeechStatus,
} from "@gram/contracts";

import type { Api } from "@/api/types";
import { accurateFits, combinedProgress, type ModelProgress } from "@/settings/voice-input-model";

import { saveSettings } from "@/settings/use-save-settings";

import type { SpeechFetch } from "./fetch-state";
import { inOrder } from "./lifecycle";

/** What to say when the app saw no press of the person's behind a question it was to ask. */
export const UNPRESSED = "Click it, or press Enter on it, so the app can ask you.";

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
 * Has the app ask the person before a first use's download, in its own window (`SpeechModels.ask`).
 * Answers the mode to fetch for: `live` when they took the streaming model alone, which is then
 * kept as their mode, or `undefined` when they said no.
 */
export const askFirst = async (
  api: Pick<Api, "speechStatus" | "updateSettings">,
  ask: NonNullable<SpeechModels["ask"]>,
  model: SpeechModelId,
  mode: SpeechMode,
): Promise<SpeechMode | undefined> => {
  const plan = await firstUseModels(api, model, mode);
  const wanted =
    plan.model === undefined
      ? { models: plan.accurate }
      : { models: [plan.model], optional: plan.accurate };
  if (wanted.models.length === 0) return mode;
  const answer = await ask({ to: "download", ...wanted });
  if (answer === "unpressed") throw new Error(UNPRESSED);
  if (answer === "none") return undefined;
  if (answer === "all" || plan.accurate.length === 0) return mode;
  await saveSettings(api, { voice: { mode: "live" } });
  return "live";
};

type InstallsStarted =
  | { readonly kind: "skipped" }
  | { readonly kind: "started" }
  | { readonly kind: "busy"; readonly message: string };

const downloadingNow = (status: SpeechStatus) =>
  status.install.state === "downloading" || status.install.state === "verifying";

/**
 * Starts each install in the lifecycle queue, and only if the fetch is still wanted when its turn
 * comes: Settings may have turned voice input off, and deleted the models, while this waited
 * behind it. A `busy` refusal counts as started only when that very model is downloading; for a
 * sibling variant downloading, or the model being removed, the stage is `busy`.
 */
export const startInstallsIfWanted = (
  api: FetchApi,
  models: readonly SpeechModelId[],
  wanted: () => boolean,
): Promise<InstallsStarted> => {
  let started: InstallsStarted = { kind: "skipped" };
  return inOrder(async () => {
    if (!wanted()) return;
    started = { kind: "started" };
    for (const id of models)
      await api.installSpeechModel(id).catch(async (error: unknown) => {
        if (!(error instanceof SpeechRefused && error.reason === "busy")) throw error;
        if (!downloadingNow(await api.speechStatus(id)))
          started = { kind: "busy", message: error.message };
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
    const update = () => {
      if (latest.size < models.length) return;
      const progress = combinedProgress(models.map((id) => latest.get(id)!));
      onProgress(progress);
      const startedThenBackAtIdle = progress.kind === "paused" || progress.kind === "absent";
      if (progress.kind === "ready" || progress.kind === "failed" || startedThenBackAtIdle)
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
    const started = await startInstallsIfWanted(api, models, go);
    if (started.kind === "skipped") return { kind: "absent", totalBytes: 0 };
    if (started.kind === "busy") {
      if (!signal.aborted)
        onFetch({ stage: name, progress: { kind: "busy", message: started.message }, models });
      return { kind: "absent", totalBytes: 0 };
    }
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
