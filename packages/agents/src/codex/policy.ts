import type { PermissionMode } from "@gram/contracts";
import type { OutwardGate } from "../host.ts";
import { gateLevel } from "../outward.ts";
import type { ApprovalsReviewer } from "./protocol/v2/ApprovalsReviewer.ts";
import type { AskForApproval } from "./protocol/v2/AskForApproval.ts";
import type { SandboxMode } from "./protocol/v2/SandboxMode.ts";

/**
 * Codex's approval policy, sandbox and approvals reviewer for a permission mode, and what changes
 * when the session is under the outward gate (`OpenSessionOptions.outwardGate`) or its CLI takes the
 * automatic reviewer (`codexAutoReviewSupported`). Policy and sandbox measured on codex 0.154.0:
 *
 * | Mode                             | Ungated                          | Gated                              |
 * | -------------------------------- | -------------------------------- | ---------------------------------- |
 * | `bypassPermissions`              | `never` + `danger-full-access`   | `untrusted` + `danger-full-access` |
 * | `auto`                           | `on-request` + `workspace-write` | the same                           |
 * | `default`, `acceptEdits`, `plan` | `on-request` + `workspace-write` | the same                           |
 * | `dontAsk`                        | `never` + `workspace-write`      | the same                           |
 *
 * The reviewer (who answers an approval request) is `user` in every gated session, and in every
 * ungated one on a CLI that has the automatic reviewer, except `auto` there: `auto_review`, a Codex
 * subagent that approves or denies each request and hands a denial back to the agent, which goes on
 * another way or says what stayed blocked. Nothing reaches the client then, and the user is asked
 * only by the agent's own words. That is Gram's Auto. On an older CLI the reviewer is left to the
 * home's config, as before it existed, and `auto` is not Auto: the session reports `default`
 * (`autoAvailable`).
 *
 * - Bypass: `never` with full access runs `git push` with no request, so a gated session never sends
 *   it. Under `untrusted` Codex asks about every command and every patch with the whole command line
 *   in the request; the adapter accepts all but the outward commands unseen (`gateVerdict`), and
 *   those become a once-only card.
 * - The sandboxed modes: the sandbox has no network, so a plain push fails, and an escalated one is
 *   a request whose card shows the command, once-only. Nothing is accepted unseen here: in a sandbox
 *   an escalation request differs from a plain one by nothing but a `reason` the model writes, so
 *   accepting on the command alone would grant every escalation.
 * - Gated `auto`: the automatic reviewer would answer the outward request in the user's place, and
 *   the gate never see it, so a gated session has no Auto and names the user whatever the home's
 *   config says.
 * - `dontAsk`: nothing can ask. The sandbox still blocks the network, but the gate doesn't hold
 *   (`gateHoldsInMode`).
 * - On a machine that holds its threads itself (`CodexHostConfig.machineHolds`), `auto` takes the
 *   `bypassPermissions` row and stays Auto, and a read-only session may take `READS_ONLY_POLICY`.
 *
 * The gate's level (`OutwardGate`) changes none of this, only which commands count: at
 * `irreversible` a push and a new PR are accepted unseen in bypass like any other command, and in a
 * sandboxed mode their escalation is an ordinary card (without "always", see `toPendingRequest`).
 */
export const policyFor = (
  mode: PermissionMode,
  outwardGate: boolean | OutwardGate = false,
  autoReviewer = false,
): {
  readonly approvalPolicy: AskForApproval;
  readonly sandbox: SandboxMode;
  readonly approvalsReviewer?: ApprovalsReviewer;
} => {
  const gated = gateLevel(outwardGate) !== undefined;
  const reviewer: { readonly approvalsReviewer?: ApprovalsReviewer } = gated
    ? { approvalsReviewer: "user" }
    : autoReviewer
      ? { approvalsReviewer: mode === "auto" ? "auto_review" : "user" }
      : {};
  switch (mode) {
    case "bypassPermissions":
      return {
        approvalPolicy: gated ? "untrusted" : "never",
        sandbox: "danger-full-access",
        ...reviewer,
      };
    case "dontAsk":
      return { approvalPolicy: "never", sandbox: "workspace-write", ...reviewer };
    default:
      return { approvalPolicy: "on-request", sandbox: "workspace-write", ...reviewer };
  }
};

/** A read-only session's: Codex's own sandbox refuses every write and the network, and nothing asks. */
export const READ_ONLY_POLICY: ReturnType<typeof policyFor> = {
  approvalPolicy: "never",
  sandbox: "read-only",
};

/**
 * A read-only session's on a machine that holds its threads itself (`machineHolds`), where Codex's
 * sandbox can't start: Codex asks before everything, and only plain reads are allowed
 * (`asksPlainRead`). It takes a home whose rules let nothing past (`asksAboutEverything`).
 */
export const READS_ONLY_POLICY: ReturnType<typeof policyFor> = {
  approvalPolicy: "untrusted",
  sandbox: "danger-full-access",
  approvalsReviewer: "user",
};

/**
 * Whether `auto` is Codex's automatic reviewer here: ungated, on a CLI that has it. Elsewhere a
 * session opened or switched to `auto` runs and reports `default`, which orchestration moves to
 * `bypassPermissions` (`modeAfterDowngrade`).
 */
export const autoAvailable = (outwardGate: boolean | OutwardGate, autoReviewer: boolean): boolean =>
  gateLevel(outwardGate) === undefined && autoReviewer;

/**
 * Whether the outward gate can hold in `mode`: every mode but `dontAsk`, whose `never` policy leaves
 * Codex nothing to ask with. For the server to decide which modes a gated thread may be put in.
 */
export const gateHoldsInMode = (mode: PermissionMode): boolean => mode !== "dontAsk";

/** Whether the adapter answers a gated session's requests in `mode`, all but the outward ones. */
export const gateAnswersInMode = (mode: PermissionMode): boolean => mode === "bypassPermissions";
