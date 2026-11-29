import type { SpeechModelId } from "@gram/contracts";

import type { ModelProgress } from "@/settings/voice-input-model";

/**
 * Where a first use's fetch of the speech models stands, as the composer shows it: the streaming
 * model dictation needs (`model`), then the Accurate models, which only sharpen it (`accurate`).
 * `busy` is a stage refused while another variant downloads or the model is being removed. The
 * fetch itself (`model-fetch.ts`) and its row (`dictation-fetch.tsx`) load only when a first use
 * needs them.
 */
export type SpeechFetch =
  | {
      readonly stage: "model" | "accurate";
      readonly progress:
        | Exclude<ModelProgress, { readonly kind: "ready" }>
        | { readonly kind: "busy"; readonly message: string };
      /** The models this stage fetches, for Stop. */
      readonly models: readonly SpeechModelId[];
    }
  | { readonly stage: "ready" };

/** Whether `fetch` is downloading or checking now, as opposed to stopped, failed or done. */
export const fetchRunning = (fetch: SpeechFetch | undefined): boolean =>
  fetch !== undefined &&
  fetch.stage !== "ready" &&
  (fetch.progress.kind === "downloading" || fetch.progress.kind === "verifying");

/**
 * Whether the Accurate stage stopped short (it failed, was refused, or Settings stopped it, with or
 * without bytes kept), which the composer's row says the mic takes up again: the next start
 * fetches what is still missing.
 */
export const accurateStalled = (fetch: SpeechFetch | undefined): boolean =>
  fetch?.stage === "accurate" && !fetchRunning(fetch);
