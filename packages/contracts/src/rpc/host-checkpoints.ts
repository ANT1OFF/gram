import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { ThreadId } from "../ids.ts";

const CommitId = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));
const CheckpointId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));

/** Files saved around a turn: the commit holding them, and the checkout's `HEAD` when they were. */
export const HostCheckpoint = Schema.Struct({
  commit: CommitId,
  /** Absent where the branch had no commit yet. */
  head: Schema.optionalKey(CommitId),
  /** A repository of its own was inside, whose files the commit doesn't hold. */
  incomplete: Schema.optionalKey(Schema.Boolean),
});
export type HostCheckpoint = typeof HostCheckpoint.Type;

/**
 * What a control plane asks of a host that names `checkpoints`: saving a checkout's files around a
 * turn, finding and putting back what was saved, and dropping a thread's. Part of `HostRpcs`, which
 * gives the error they fail with.
 */
export const hostCheckpointRpcs = <E extends Schema.Top>(failed: E) =>
  [
    Rpc.make("host.checkpoints.save", {
      payload: {
        path: Schema.String,
        threadId: ThreadId,
        id: CheckpointId,
        /** After this long the host gives up and saves nothing: the agent may have begun. */
        withinMs: Schema.Int,
      },
      error: failed,
    }),
    Rpc.make("host.checkpoints.find", {
      payload: { path: Schema.String, threadId: ThreadId, id: CheckpointId },
      success: Schema.Struct({ found: Schema.optionalKey(HostCheckpoint) }),
      error: failed,
    }),
    Rpc.make("host.checkpoints.restore", {
      payload: { path: Schema.String, commit: CommitId },
      error: failed,
    }),
    Rpc.make("host.checkpoints.prune", {
      payload: { path: Schema.String, threadId: ThreadId },
      error: failed,
    }),
  ] as const;
