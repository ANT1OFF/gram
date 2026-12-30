import type { Dream, DreamFailure, ThreadError } from "@gram/contracts";

const TO_DO: Readonly<Partial<Record<ThreadError["kind"], string>>> = {
  auth: "Check that its agent is signed in where it ran, then try again.",
  costGuard: "A spending limit stopped it. Once the limit is raised, try again.",
  modelUnavailable: "Update now picks a model again from those listed; Try again uses this one.",
  rateLimit: "Try again once the usage limit resets.",
};

/** What a failed update is kept with: the sentence saying what to do, where its agent's error tells. */
export const afterFailure = (
  failure: DreamFailure,
  error: ThreadError | undefined,
): Pick<Dream, "nextStep"> => {
  const nextStep = failure !== "agent_error" || error === undefined ? undefined : TO_DO[error.kind];
  return nextStep === undefined ? {} : { nextStep };
};

/** The newest memory update, which the schedule counts from; imports aren't one. */
export const newestUpdate = (dreams: ReadonlyArray<Dream>): Dream | undefined =>
  dreams
    .filter((dream) => dream.kind === "dream")
    .reduce<Dream | undefined>(
      (newest, dream) =>
        newest === undefined || dream.createdAt > newest.createdAt ? dream : newest,
      undefined,
    );
