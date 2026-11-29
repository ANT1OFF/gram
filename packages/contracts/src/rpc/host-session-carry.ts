import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { ThreadId } from "../ids.ts";
import {
  CarriedFile,
  CarriedSessionRef,
  SESSION_CARRY_MAX_FILES,
  SESSION_CARRY_PART_BYTES,
} from "../session-carry.ts";
import { PositiveInt } from "./shared.ts";

/**
 * What a control plane asks of a host to carry an agent's own session to another machine
 * (`session-carry.ts`), served by a host that names `session-carry`: listing and reading one
 * session's files where a thread leaves, staging and placing them where it moves to, and removing
 * them. Part of `HostRpcs`, which gives the errors every one of them fails with.
 */
export const hostSessionCarryRpcs = <E extends Schema.Top>(readErrors: E) =>
  [
    Rpc.make("host.sessionCarry.list", {
      payload: CarriedSessionRef,
      success: Schema.Struct({
        files: Schema.Array(CarriedFile).check(Schema.isMaxLength(SESSION_CARRY_MAX_FILES)),
      }),
      error: readErrors,
    }),
    Rpc.make("host.sessionCarry.read", {
      payload: {
        ...CarriedSessionRef.fields,
        name: Schema.String,
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        length: PositiveInt.check(Schema.isLessThanOrEqualTo(SESSION_CARRY_PART_BYTES)),
      },
      success: Schema.Struct({ data: Schema.String }),
      error: readErrors,
    }),
    Rpc.make("host.sessionCarry.write", {
      payload: {
        ...CarriedSessionRef.fields,
        threadId: ThreadId,
        name: Schema.String,
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        data: Schema.String,
      },
      success: Schema.Struct({ written: Schema.Int }),
      error: readErrors,
    }),
    Rpc.make("host.sessionCarry.place", {
      payload: {
        ...CarriedSessionRef.fields,
        threadId: ThreadId,
        files: Schema.Array(CarriedFile).check(Schema.isMaxLength(SESSION_CARRY_MAX_FILES)),
      },
      success: Schema.Struct({
        placed: Schema.Boolean,
        /** The files this call put in place: one that was there already, the same, is not among them. */
        installed: Schema.optionalKey(
          Schema.Array(Schema.String).check(Schema.isMaxLength(SESSION_CARRY_MAX_FILES)),
        ),
        /** Why nothing was placed, in the host's words. */
        note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
      }),
      error: readErrors,
    }),
    Rpc.make("host.sessionCarry.drop", {
      payload: {
        ...CarriedSessionRef.fields,
        threadId: ThreadId,
        /**
         * Only these files, in the folder a `place` for this `cwd` puts them, and what is staged:
         * what a move that is abandoned takes back, never a session that was there before it.
         * Left out: the session's files wherever they are on the host, as where a thread left.
         */
        only: Schema.optionalKey(
          Schema.Array(Schema.String).check(Schema.isMaxLength(SESSION_CARRY_MAX_FILES)),
        ),
      },
      success: Schema.Struct({ dropped: Schema.Boolean }),
      error: readErrors,
    }),
  ] as const;
