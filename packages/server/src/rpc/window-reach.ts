import * as Context from "effect/Context";
import * as Predicate from "effect/Predicate";

/**
 * What a person signed in through a window's sign-in (`Actor.window`, `http/fronted-identity.ts`)
 * may not do here. That sign-in was lent by another app and ends with it, so its person does the
 * workspace's work (threads, messages, answers, pull requests, their own view) and sets up nothing
 * that would go on after it: what every later agent in the workspace is told (shared memory and
 * what dreams adopt into it), how the orchestrator runs and what it may start (its charter,
 * resuming it, letting a held brief go, a project's scripts, a workspace's environment), or the
 * removal of a workspace others work in. Stopping and pausing stay theirs. Those are done from a
 * sign-in of the person's own, such as a browser's.
 */
export const WINDOW_REFUSED_RPCS: ReadonlySet<string> = new Set([
  "memory.write",
  "memory.delete",
  "memory.restore",
  "dream.adopt",
  "dream.merge",
  "dream.revert",
  "orchestrator.setCharter",
  "orchestrator.releaseHeldBrief",
  "projects.saveScripts",
  "workspace.remove",
]);

const fieldsOf = (payload: unknown): Record<string, unknown> =>
  Predicate.isObject(payload) ? payload : {};

/**
 * Whether a window's sign-in may not make this call: one of {@link WINDOW_REFUSED_RPCS}, or one
 * whose input turns something back on that would then go on after it: resuming orchestration or
 * a feature, or unparking a thread (unparking a workspace's orchestrator resumes it), or a
 * workspace saved with a charter or an environment.
 */
export const windowRefuses = (action: string, payload: unknown): boolean => {
  if (WINDOW_REFUSED_RPCS.has(action)) return true;
  const fields = fieldsOf(payload);
  switch (action) {
    case "orchestrator.setPaused":
    case "orchestrator.setFeaturePaused":
      return fields["paused"] !== true;
    case "thread.park":
      return fields["parked"] !== true;
    case "workspace.save":
      return "charter" in fields || "environment" in fields;
    default:
      return false;
  }
};

/**
 * Whether an answer approves a tool for every later session (`always`): a rule kept after a
 * window's sign-in ends, so not its to give. Once, or for the session, is the thread's work.
 */
export const keepsARule = (answer: {
  readonly kind: string;
  readonly decision?: string;
  readonly scope?: string;
}): boolean =>
  answer.kind === "approval" && answer.decision === "allow" && answer.scope === "always";

export const WINDOW_REFUSAL =
  "Do this in your browser: a window's sign-in can't change what would outlast it.";

/**
 * Whether this fiber's caller signed in through a window's sign-in: set with `ActingPerson` where
 * the caller is known (the RPC guard, `POST /asks/answer`), and read where a card's answer is
 * taken (`reachRefusal`).
 */
export const ActingInWindow = Context.Reference<boolean>("@gram/server/ActingInWindow", {
  defaultValue: () => false,
});
