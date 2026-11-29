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
 * sign-in of the person's own, such as a browser's. `orchestrator.switch` always names the
 * orchestrator's model, which the charter keeps.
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
  "orchestrator.switch",
  "projects.saveScripts",
  "workspace.remove",
]);

const hasItems = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

const fieldsOf = (payload: unknown): Record<string, unknown> =>
  Predicate.isObject(payload) ? payload : {};

/**
 * Whether a window's sign-in may not make this call: one of {@link WINDOW_REFUSED_RPCS}, or one
 * whose input sets up what would go on after it: resuming orchestration or a feature, unparking a
 * thread (unparking a workspace's orchestrator resumes it), a change to a workspace that exists
 * (its name, projects, home, charter or environment; making a new one stays open, without a
 * charter or an environment), the orchestrator's model of a workspace that exists (a handoff or a
 * task that names one, which the charter keeps), or permission rules kept in a project's settings for every later session
 * (`permissionRules` on a close or a worktree's removal).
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
      return "id" in fields || "charter" in fields || "environment" in fields;
    case "orchestrator.handoff":
      return "model" in fields;
    case "workspace.startTask":
      return "orchestrator" in fields && "workspaceId" in fieldsOf(fields["target"]);
    case "thread.close":
    case "worktree.remove":
      return hasItems(fields["permissionRules"]);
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
