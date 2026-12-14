import type { HostUnavailable, ThreadId } from "@gram/contracts";
import {
  HostFailed,
  hostServes,
  type HostHello,
  type HostJobObservation,
  type HostJobResult,
  type HostJobStart,
} from "@gram/contracts/host";
import { canonicalizeOrOwned } from "@gram/git";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import { dirname, resolve } from "node:path";
import { observeTarget } from "../jobs/observe.ts";
import { startProcess } from "../jobs/process.ts";
import type { FolderGate } from "./folders.ts";
import type { HostSessionsService } from "./sessions.ts";

type JobRef = Pick<HostJobStart, "id" | "threadId">;
interface Jobs<E> {
  readonly tail?: (request: JobRef) => Stream.Stream<string, E>;
  readonly observe?: (request: HostJobObservation) => Effect.Effect<string, E>;
  readonly start: (request: HostJobStart) => Effect.Effect<number, E>;
  readonly wait: (request: JobRef) => Effect.Effect<HostJobResult, E>;
}

export type HostJobsConnection = Jobs<HostFailed | HostUnavailable>;
export interface HostJobs extends Jobs<HostFailed> {
  readonly running: () => number;
}

const unsupported = new HostFailed({ message: "This machine does not support worker jobs." });

export const jobsServed = (
  jobs: HostJobs | undefined,
  gated: <A>(run: Effect.Effect<A, HostFailed>) => Effect.Effect<A, HostFailed>,
) => ({
  "host.jobs.observe": (request: HostJobObservation) =>
    jobs?.observe?.(request) ?? Effect.fail(unsupported),
  "host.jobs.start": (request: HostJobStart) =>
    jobs ? gated(jobs.start(request)) : Effect.fail(unsupported),
  "host.jobs.tail": (request: JobRef) =>
    jobs?.tail?.(request).pipe(Stream.catch(() => Stream.empty)) ?? Stream.empty,
  "host.jobs.wait": (request: JobRef) => jobs?.wait(request) ?? Effect.fail(unsupported),
});

export const jobCalls = <E, F>(
  hello: HostHello,
  client: {
    "host.jobs.observe": NonNullable<Jobs<E>["observe"]>;
    "host.jobs.start": Jobs<E>["start"];
    "host.jobs.wait": Jobs<E>["wait"];
    "host.jobs.tail": (request: JobRef) => Stream.Stream<string, F>;
  },
  through: <A>(call: Effect.Effect<A, E>) => Effect.Effect<A, HostUnavailable | HostFailed>,
  throughStream: (stream: Stream.Stream<string, F>) => Stream.Stream<string, HostUnavailable>,
): HostJobsConnection => ({
  ...(hostServes(hello, "job-tails")
    ? { tail: (request: JobRef) => throughStream(client["host.jobs.tail"](request)) }
    : {}),
  ...(hostServes(hello, "worker-waits")
    ? { observe: (request: HostJobObservation) => through(client["host.jobs.observe"](request)) }
    : {}),
  start: (request) => through(client["host.jobs.start"](request)),
  wait: (request) => through(client["host.jobs.wait"](request)),
});

const refused = () =>
  new HostFailed({ message: "This host could not start or adopt the job for this worker." });

export const jobsOn = (
  sessions: Pick<HostSessionsService, "workerJobScope">,
  gate: FolderGate,
  secrets: ReadonlyArray<string>,
  path: Effect.Effect<string> = Effect.sync(() => process.env["PATH"] ?? ""),
) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const entries = new Map<
      string,
      { threadId: ThreadId; result: Deferred.Deferred<HostJobResult> }
    >();
    const updates = new Map<string, Stream.Stream<string>>();
    const active = new Set<number>();
    const completed: string[] = [];
    const launch = yield* Semaphore.make(1);
    const entryOf = ({ id, threadId }: JobRef) =>
      Effect.gen(function* () {
        const entry =
          entries.get(id) ?? (yield* launch.withPermits(1)(Effect.sync(() => entries.get(id))));
        return entry?.threadId === threadId ? entry : undefined;
      });
    return {
      running: () => active.size,
      observe: ({ root, handle, threadId, target, baseline, otherCheckouts }) =>
        Effect.gen(function* () {
          if (!sessions.workerJobScope) return yield* refused();
          const folder = yield* gate.admit(root, "session").pipe(Effect.mapError(refused));
          const ownership = yield* sessions.workerJobScope(
            handle,
            threadId,
            root,
            target.kind === "processExited" && baseline === undefined,
          );
          for (const pid of active) ownership.excluded.add(pid);
          return yield* observeTarget({
            root: folder.path,
            target,
            secrets,
            ...(baseline === undefined ? {} : { baseline }),
            adoption: {
              ...ownership,
              otherCheckouts: [...ownership.otherCheckouts, ...(otherCheckouts ?? [])].map(
                canonicalizeOrOwned,
              ),
            },
            admit: (parent) => gate.admit(parent, "session"),
          }).pipe(Effect.mapError(refused));
        }),
      start: (request) =>
        launch.withPermits(1)(
          Effect.gen(function* () {
            const { handle, threadId, root, id, pid, command, cwd, logPath } = request;
            if (
              entries.has(id) ||
              !sessions.workerJobScope ||
              (pid === undefined) === (command === undefined)
            )
              return yield* refused();
            const folder = yield* gate.admit(root, "session").pipe(Effect.mapError(refused));
            const work =
              cwd === undefined
                ? folder
                : yield* gate
                    .admit(resolve(folder.path, cwd), "session")
                    .pipe(Effect.mapError(refused));
            if (logPath !== undefined) {
              const parent = dirname(resolve(work.path, logPath));
              if (parent !== work.path)
                yield* gate.admit(parent, "session").pipe(Effect.mapError(refused));
            }
            const loginPath = yield* path;
            const adoption = yield* sessions.workerJobScope(
              handle,
              threadId,
              root,
              pid !== undefined,
            );
            for (const other of active) adoption.excluded.add(other);
            const result = yield* Deferred.make<HostJobResult>();
            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                const child = yield* startProcess({
                  root: folder.path,
                  secrets,
                  loginPath,
                  adoption: {
                    ...adoption,
                    otherCheckouts: [
                      ...adoption.otherCheckouts,
                      ...(request.otherCheckouts ?? []),
                    ].map(canonicalizeOrOwned),
                  },
                  ...(command === undefined ? {} : { command }),
                  ...(pid === undefined ? {} : { pid }),
                  cwd: work.path,
                  ...(logPath === undefined ? {} : { logPath }),
                }).pipe(Effect.mapError(refused));
                active.add(child.pid);
                entries.set(id, { threadId, result });
                updates.set(id, child.updates);
                yield* Effect.forkIn(
                  Effect.interruptible(
                    child.ended.pipe(
                      Effect.catchCause(() => Effect.succeed({ state: "lost" as const, tail: "" })),
                      Effect.flatMap((end) => Deferred.succeed(result, end)),
                      Effect.ensuring(
                        Effect.sync(() => {
                          active.delete(child.pid);
                          updates.delete(id);
                          completed.push(id);
                          if (completed.length > 256) entries.delete(completed.shift()!);
                        }),
                      ),
                    ),
                  ),
                  scope,
                );
                return child.pid;
              }),
            );
          }),
        ),
      tail: (request) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const entry = yield* entryOf(request);
            if (!entry) return Stream.empty;
            return (updates.get(request.id) ?? Stream.empty).pipe(
              Stream.interruptWhen(Deferred.await(entry.result)),
            );
          }),
        ),
      wait: (request) =>
        Effect.gen(function* () {
          const entry = yield* entryOf(request);
          if (!entry) return yield* refused();
          return yield* Deferred.await(entry.result);
        }),
    } satisfies HostJobs;
  });
