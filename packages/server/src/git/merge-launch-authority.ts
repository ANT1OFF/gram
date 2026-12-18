import {
  type BoundPr,
  type MergeIntent,
  samePr,
  mergesWhenReadyByDefault,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { creationScope, createdInClone } from "../persistence/pr-creations.ts";
import { mergeDelegationStands } from "../orchestration/rules.ts";
import type { ThreadUpdateContext } from "../persistence/thread-store.ts";
import { bindingOf } from "./extra-prs.ts";
import {
  userMergeAuthorizationMatches,
  userMergeDelegationIsLive,
} from "./user-merge-authorization.ts";

/**
 * A launch's last check of its authority, run by the store inside the launch fence's transaction
 * (`ThreadStore.reserveMergeFence`): its thread still holds this very intent, unheld and
 * unparked, in a workspace that isn't paused, and the delegation or reused approval it went under
 * still stands as it did when the launch was decided.
 */
export const launchAuthority =
  ({
    threadId,
    bound,
    intent,
    owned,
    reusedScope,
  }: {
    readonly threadId: ThreadId;
    readonly bound: BoundPr;
    readonly intent: MergeIntent;
    readonly owned: { readonly projects: string; readonly branch: string } | undefined;
    readonly reusedScope:
      | { readonly thread: Thread; readonly context: ThreadUpdateContext }
      | undefined;
  }) =>
  (current: Thread | undefined, context: ThreadUpdateContext | undefined): boolean => {
    const binding = current === undefined ? undefined : bindingOf(current, bound);
    if (
      current === undefined ||
      context === undefined ||
      current.parked ||
      current.babysit?.phase === "watching" ||
      binding === undefined ||
      !samePr(binding, bound) ||
      binding.mergeWhenReady?.setAt !== intent.setAt ||
      binding.mergeWhenReady.hold !== undefined ||
      context.workspace?.paused !== undefined
    )
      return false;
    if (intent.defaultAuthorization !== undefined) {
      const scope = creationScope(current);
      if (
        !scope ||
        !createdInClone(scope, bound.repo) ||
        !context.workspace ||
        !mergesWhenReadyByDefault(context.workspace.charter) ||
        current.spawnedBy?.mergeHold ||
        current.checkout.branch !== owned?.branch ||
        current.currentCheckout !== undefined ||
        current.extraPrs?.some((extra) => samePr(extra, bound)) ||
        JSON.stringify(binding.mergeWhenReady) !== JSON.stringify(intent)
      )
        return false;
    }
    if (intent.allowedBy === "autonomy")
      return (
        owned !== undefined &&
        mergeDelegationStands({
          callerId: threadId,
          caller: context.caller,
          target: current,
          state: context.workspace,
        }) &&
        JSON.stringify(context.workspace?.workspace.projectIds) === owned.projects
      );
    if (intent.userAuthorization?.reused === true) {
      const approval = intent.userAuthorization;
      return (
        reusedScope !== undefined &&
        userMergeAuthorizationMatches(approval.callerId, current, bound, intent.method) &&
        userMergeDelegationIsLive(approval.callerId, current, context) &&
        JSON.stringify(binding.mergeWhenReady) === JSON.stringify(intent) &&
        JSON.stringify(current.checkout) === JSON.stringify(reusedScope.thread.checkout) &&
        JSON.stringify(current.extraCheckouts) ===
          JSON.stringify(reusedScope.thread.extraCheckouts) &&
        JSON.stringify(context.workspace?.workspace.projectIds) ===
          JSON.stringify(reusedScope.context.workspace?.workspace.projectIds)
      );
    }
    return true;
  };
