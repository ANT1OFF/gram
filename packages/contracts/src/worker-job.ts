import { HostId } from "./ids.ts";
import * as Schema from "effect/Schema";

export const WorkerJob = Schema.Struct({
  id: Schema.String,
  label: Schema.String.check(Schema.isMaxLength(100)),
  host: Schema.String,
  hostId: Schema.optionalKey(HostId),
  startedAt: Schema.Number,
  expectedMinutes: Schema.optionalKey(Schema.Number),
  pid: Schema.optionalKey(Schema.Int),
  state: Schema.Literals(["queued", "running", "exited", "lost"]),
  endedAt: Schema.optionalKey(Schema.Number),
  code: Schema.optionalKey(Schema.Int),
  signal: Schema.optionalKey(Schema.String),
  tail: Schema.String.check(Schema.isMaxLength(4096)),
  notified: Schema.optionalKey(Schema.Boolean),
});
export type WorkerJob = typeof WorkerJob.Type;

export const activeJob = (job: WorkerJob) => job.state === "running" || job.state === "queued";

export const hasRunningJob = (thread: { readonly jobs?: ReadonlyArray<WorkerJob> }) =>
  thread.jobs?.some(activeJob) === true;
