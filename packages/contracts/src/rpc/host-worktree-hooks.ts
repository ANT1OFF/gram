import type * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import {
  WorktreeHookInspection,
  WorktreeHookOutcome,
  WorktreeHookRequest,
  WorktreeHookRun,
} from "../worktree-hooks.ts";

/**
 * What a control plane asks of a host that names `worktree-hooks`: reading a checkout's setup or
 * cleanup script, and running it. Part of `HostRpcs`, which gives the error they fail with.
 */
export const hostWorktreeHookRpcs = <E extends Schema.Top>(failed: E) =>
  [
    Rpc.make("host.worktreeHooks.inspect", {
      payload: WorktreeHookRequest.fields,
      success: WorktreeHookInspection,
      error: failed,
    }),
    Rpc.make("host.worktreeHooks.run", {
      payload: WorktreeHookRun.fields,
      success: WorktreeHookOutcome,
      error: failed,
    }),
  ] as const;
