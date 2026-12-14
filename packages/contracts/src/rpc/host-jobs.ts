import * as Schema from "effect/Schema";
import { ThreadId } from "../ids.ts";
import { WorkerEvent } from "../wake-conditions.ts";
import { PositiveInt } from "./shared.ts";

export const HostJobObservation = Schema.Struct({
  handle: Schema.String,
  threadId: ThreadId,
  root: Schema.NonEmptyString,
  target: WorkerEvent,
  baseline: Schema.optionalKey(Schema.String),
  otherCheckouts: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HostJobObservation = typeof HostJobObservation.Type;

export const HostJobStart = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  handle: Schema.String,
  threadId: ThreadId,
  root: Schema.NonEmptyString,
  cwd: Schema.optionalKey(Schema.NonEmptyString),
  command: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(8192))),
  pid: Schema.optionalKey(PositiveInt),
  otherCheckouts: Schema.optionalKey(Schema.Array(Schema.String)),
  logPath: Schema.optionalKey(Schema.NonEmptyString),
});
export type HostJobStart = typeof HostJobStart.Type;

export const HostJobResult = Schema.Struct({
  state: Schema.Literals(["lost", "exited"]),
  code: Schema.optionalKey(Schema.Int),
  signal: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^SIG[A-Z0-9]{1,12}$/))),
  tail: Schema.String.check(Schema.isMaxLength(4096)),
});
export type HostJobResult = typeof HostJobResult.Type;
