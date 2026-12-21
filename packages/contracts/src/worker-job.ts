import { ResourceName } from "./wake-conditions.ts";
import { HostId, ThreadId } from "./ids.ts";
import * as Schema from "effect/Schema";

export const MAX_JOB_COMMAND = 8192;
export const JobCommand = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_JOB_COMMAND));

export const WorkerJob = Schema.Struct({
  id: Schema.String,
  label: Schema.String.check(Schema.isMaxLength(100)),
  command: Schema.optionalKey(JobCommand),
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

/** The live queue position shown on a worker. Only the workspace can grant a slot. */
export const LockWait = Schema.Struct({ name: ResourceName, behind: ThreadId });
export type LockWait = typeof LockWait.Type;

/** A job or a queued request that will bring the worker back without a timer. */
export const hasJobActivity = (thread?: {
  readonly jobs?: readonly WorkerJob[];
  readonly lockWaits?: readonly LockWait[];
}) => thread !== undefined && (hasRunningJob(thread) || (thread.lockWaits?.length ?? 0) > 0);
