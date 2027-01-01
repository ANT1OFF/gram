import { gateAsks, outwardKind } from "@gram/agents";
import {
  AppToolError,
  effectiveCheckout,
  GOAL_TRIES,
  goalStand,
  goalTarget,
  hostOf,
  LOCAL_HOST_ID,
  NumberGoal,
  sessionHostOf,
  type Thread,
  type ThreadId,
  type WorkerJob,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import { type AppToolDefinition, defineAppTool, failed } from "../app-tools/definition.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig } from "../config.ts";
import { actionGuard } from "../embedding/guard.ts";
import { requestActions } from "../embedding/hooked-requests.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { type JobEnd, scrubCommand, scrubLine, startProcess } from "../jobs/process.ts";
import { remoteProcess } from "../jobs/remote.ts";
import { userMessagesOf } from "../orchestration/user-words.ts";
import { findUserMessages, ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { withProfile } from "../thread-profiles/policy.ts";
import { failureText, type Measured, measuredBy, readingText, standingOf } from "./measure.ts";

const SET = "set_number_goal";
const MEASURE = "measure_goal";

const CHANGE_LIMIT = 80;
const CALL_WAITS = "40 seconds";
const LONGEST = "1 hour";

const LATER = {
  state: "measuring",
  next: "The command is still running. End your turn rather than wait: Gram brings you the number when it ends. Change nothing in the checkout until then.",
} as const;

const fields = NumberGoal.fields;
const setInput = Schema.Struct({
  title: fields.title,
  command: fields.command,
  reads: fields.reads,
  unit: fields.unit,
  direction: fields.direction,
  target: fields.target,
  tries: Schema.optionalKey(fields.tries),
});
const measureInput = Schema.Struct({
  change: Schema.NonEmptyString.check(Schema.isMaxLength(CHANGE_LIMIT)),
});

const refuse = (tool: string, message: string) => new AppToolError({ tool, message });

const asks = (thread: Thread, command: string) =>
  thread.mode !== "bypassPermissions" ||
  gateAsks(
    withProfile({ audience: "plain", outwardGate: undefined }, thread).outwardGate,
    outwardKind(command),
  );

interface Site {
  readonly root: string;
  readonly hostId: ReturnType<typeof hostOf>;
  readonly host: string;
  readonly handle: string | undefined;
}

/** The two tools a thread works towards a number with. */
export const makeNumberGoalTools = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const guard = yield* actionGuard;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
  const machines = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
  const measuring = new Set<ThreadId>();
  const unanswered = new Map<ThreadId, string>();

  const threadOf = (tool: string, id: ThreadId) =>
    store.getThread(id).pipe(Effect.mapError(() => refuse(tool, "Unknown thread.")));

  const awaitsYes = (id: ThreadId) =>
    Effect.gen(function* () {
      const cards = yield* store.listRequests(id);
      if (cards.some((card) => card.kind === "approval" && card.displayName === SET))
        return `The goal isn't set yet: ${SET} still waits for the user's yes. Wait for that call's answer, and don't ask again.`;
      const title = unanswered.get(id);
      return title === undefined
        ? undefined
        : `"${title}" still needs the user's yes, so it isn't set. The call that asked them ended before they answered: its card is gone, and its command never ran. Call ${SET} again to ask again.`;
    });

  const siteOf = (tool: string, thread: Thread): Effect.Effect<Site, AppToolError> =>
    Effect.gen(function* () {
      if (thread.mode === "plan" || thread.mode === "dontAsk")
        return yield* refuse(tool, "The thread's permission mode runs no commands.");
      const checkout = effectiveCheckout(thread);
      const hostId = hostOf(checkout);
      if (sessionHostOf(thread) !== hostId || (config?.headless && hostId === LOCAL_HOST_ID))
        return yield* refuse(tool, "The command must run on the thread's own machine.");
      if (hostId === LOCAL_HOST_ID)
        return { root: checkout.path, hostId, host: "local", handle: undefined };
      const away = () => refuse(tool, "The thread's machine can't be reached now.");
      if (machines === undefined) return yield* away();
      const machine = yield* machines.get(hostId).pipe(Effect.mapError(away));
      const session = yield* runtimes
        .session(thread.id)
        .pipe(Effect.mapError(() => refuse(tool, "The thread has no session on its machine.")));
      const handle = session.joinedSessionHandle;
      if (machine.jobs === undefined || handle === undefined)
        return yield* refuse(tool, "The host on the thread's machine is too old to measure.");
      return { root: checkout.path, hostId, host: machine.name ?? hostId, handle };
    });

  const authorize = (tool: string, id: ThreadId, command: string) =>
    Effect.forEach(
      requestActions({ toolName: "Bash", input: { command } }),
      (action) =>
        guard(
          id,
          { ...action, initiator: "agent" },
          Effect.succeed({
            toolName: "Bash",
            displayName: tool,
            input: action.detail,
            description: command,
          }),
        ).pipe(Effect.mapError(() => refuse(tool, "The host did not authorize this command."))),
      { discard: true },
    );

  const launch = (site: Site, id: ThreadId, jobId: string, command: string) =>
    site.hostId === LOCAL_HOST_ID
      ? startProcess({ root: site.root, command, secrets: config?.secretPaths ?? [] }).pipe(
          Effect.map((child) => child.ended),
        )
      : machines === undefined || site.handle === undefined
        ? Effect.fail(new Error("No session on the machine"))
        : remoteProcess(
            machines,
            site.hostId,
            { threadId: id, id: jobId, handle: site.handle, root: site.root, command },
            remote?.watch,
          ).pipe(Effect.map((process) => process.ended));

  const settle = (id: ThreadId, jobId: string, goal: NumberGoal | undefined) =>
    runtimes.updateThread(id, (row) => {
      const { numberGoal: held, ...rest } = row;
      const next = held?.measuring?.jobId === jobId ? goal : held;
      return {
        ...rest,
        jobs: (row.jobs ?? []).filter((job) => job.id !== jobId),
        ...(next === undefined ? {} : { numberGoal: next }),
      };
    });

  const record = (
    id: ThreadId,
    jobId: string,
    goal: NumberGoal,
    change: string | undefined,
    before: NumberGoal | undefined,
    measured: Measured,
  ) =>
    Effect.gen(function* () {
      const first = goal.readings.length === 0;
      if (measured.kind === "lost" || (first && measured.kind === "failed")) {
        yield* settle(id, jobId, first ? before : goal);
        return undefined;
      }
      const next: NumberGoal = {
        ...goal,
        readings: [
          ...goal.readings,
          {
            at: yield* Clock.currentTimeMillis,
            ...(measured.kind === "number" ? { value: measured.value } : {}),
            ...(change === undefined ? {} : { change }),
          },
        ],
      };
      yield* settle(id, jobId, next);
      yield* runtimes.emitChunk(id, { type: "data-number-goal", id: randomUUID(), data: next });
      return next;
    });

  const unread = (goal: NumberGoal, measured: Measured): string =>
    [
      measured.kind === "failed"
        ? failureText(measured)
        : "The command was cut off, so nobody knows its number.",
      goal.readings.length === 0
        ? `The goal "${goal.title}" isn't set: it needs a first number. Get the command to work, then call ${SET} again.`
        : `It used no try. Call ${MEASURE} again.`,
    ].join("\n");

  const measure = (
    tool: string,
    id: ThreadId,
    site: Site,
    goal: NumberGoal,
    before: NumberGoal | undefined,
    change?: string,
  ) =>
    Effect.gen(function* () {
      yield* authorize(tool, id, goal.command).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (tool === SET) unanswered.set(id, goal.title);
          }),
        ),
      );
      if (measuring.has(id))
        return yield* refuse(tool, "A measurement is running. Gram brings you its number.");
      measuring.add(id);
      const startedAt = yield* Clock.currentTimeMillis;
      const job: WorkerJob = {
        id: randomUUID(),
        startedAt,
        state: "running",
        host: scrubLine(site.host),
        hostId: site.hostId,
        label: scrubLine(goal.title),
        command: scrubCommand(goal.command),
        tail: "",
        notified: true,
      };
      const done = yield* Deferred.make<void>();
      let answer: { measured: Measured; next: NumberGoal | undefined } | undefined;
      let awaited = true;
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* runtimes.updateThread(id, (row) => ({
            ...row,
            jobs: [...(row.jobs ?? []), job],
            numberGoal: {
              ...goal,
              measuring: { jobId: job.id, ...(change === undefined ? {} : { change }) },
            },
          }));
          const ended = yield* launch(site, id, job.id, goal.command).pipe(
            Effect.tapError(() => settle(id, job.id, before).pipe(Effect.ignore)),
            Effect.mapError(() => refuse(tool, "The command could not be started.")),
          );
          yield* Effect.forkIn(
            Effect.interruptible(
              Effect.gen(function* () {
                const end: JobEnd | "timeout" = yield* ended.pipe(
                  Effect.timeoutOrElse({
                    duration: LONGEST,
                    orElse: () => Effect.succeed("timeout" as const),
                  }),
                );
                const took = (yield* Clock.currentTimeMillis) - startedAt;
                const measured = measuredBy(goal, end, took);
                const next = yield* record(id, job.id, goal, change, before, measured);
                measuring.delete(id);
                answer = { measured, next };
                if (awaited) return yield* Deferred.succeed(done, undefined);
                const text =
                  next === undefined ? unread(goal, measured) : readingText(next, measured);
                yield* runtimes.sendNotice(
                  id,
                  `goal:${job.id}`,
                  { text, wordsFrom: [] },
                  { steer: false },
                );
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("a goal's number could not be kept", cause),
                ),
                Effect.ensuring(Effect.sync(() => measuring.delete(id))),
              ),
            ),
            scope,
          );
        }),
      ).pipe(
        Effect.mapError((error) => (error instanceof AppToolError ? error : failed(tool)(error))),
        Effect.onError(() => Effect.sync(() => measuring.delete(id))),
      );
      yield* Deferred.await(done).pipe(Effect.timeoutOption(CALL_WAITS));
      if (answer === undefined) {
        awaited = false;
        return LATER;
      }
      const { measured, next } = answer;
      if (next === undefined) return yield* refuse(tool, unread(goal, measured));
      return {
        ...standingOf(next),
        ...(measured.kind === "failed" ? { problem: failureText(measured) } : {}),
      };
    });

  const wroteSince = (id: ThreadId, at: number) =>
    findUserMessages(store, id, {
      from: "newest",
      count: 1,
      keep: (message) => userMessagesOf([message]).length > 0,
    }).pipe(Effect.map(([message]) => (message?.metadata?.createdAt ?? 0) > at));

  const setGoal = defineAppTool({
    descriptor: {
      name: SET,
      class: "outwardGated",
      description: `Set a number the user asked you to reach in this checkout, such as test time, bundle size or lint errors. Gram runs \`command\` now for the first number, and again at each \`${MEASURE}\` after a change. \`reads\`: "seconds" is how long the command takes, "output" the last number on its last line; it must exit 0. Use the user's target and tries (${GOAL_TRIES} unless they say). While a goal is open or out of tries, only a new message from the user lets you set another.`,
    },
    audience: ["plain"],
    input: setInput,
    approvalRequiresResolvedTarget: true,
    resolve: (id, input) =>
      Effect.gen(function* () {
        const thread = yield* threadOf(SET, id);
        const held = thread.numberGoal;
        if (measuring.has(id))
          return yield* refuse(SET, "A measurement is running. Gram brings you its number.");
        if (
          held !== undefined &&
          goalStand(held) !== "reached" &&
          !(yield* wroteSince(id, held.startedAt))
        )
          return yield* refuse(
            SET,
            `"${held.title}" (${goalTarget(held)}) is the goal the user asked for, and they have written nothing since. Work on it with ${MEASURE}, or tell them why another would be better.`,
          );
        const site = yield* siteOf(SET, thread);
        return { input, site, held, ask: asks(thread, input.command) };
      }),
    needsApproval: (_id, _input, { ask }) => Effect.succeed(ask),
    describe: (_id, { input, site }) =>
      Effect.succeed(
        `Work towards "${input.title}", ${goalTarget(input)}, in up to ${input.tries ?? GOAL_TRIES} tries. Gram runs this now and after each try in ${site.root}, without asking again: ${input.command}`,
      ),
    cardEnded: (id, { input }, how) =>
      Effect.sync(() => {
        if (how === "unanswered") unanswered.set(id, input.title);
        else unanswered.delete(id);
      }),
    handle: (id, { input, site, held }) =>
      Effect.gen(function* () {
        unanswered.delete(id);
        const goal: NumberGoal = {
          ...input,
          tries: input.tries ?? GOAL_TRIES,
          id: randomUUID(),
          startedAt: yield* Clock.currentTimeMillis,
          readings: [],
        };
        return yield* measure(SET, id, site, goal, held);
      }),
  });

  const measureGoal = defineAppTool({
    descriptor: {
      name: MEASURE,
      class: "outwardGated",
      description: `Have Gram measure the number of the goal set with \`${SET}\` again, after a change of yours. Each call uses one try, also when the command fails. \`change\` says what you changed, in at most ${CHANGE_LIMIT} characters.`,
    },
    audience: ["plain"],
    input: measureInput,
    handle: (id, { change }) =>
      Effect.gen(function* () {
        const thread = yield* threadOf(MEASURE, id);
        const held = thread.numberGoal;
        if (held === undefined || held.readings.length === 0)
          return yield* refuse(
            MEASURE,
            measuring.has(id)
              ? "The first measurement is running. Gram brings you its number."
              : ((yield* awaitsYes(id)) ?? `This thread has no goal. Set one with ${SET}.`),
          );
        const { measuring: _measuring, ...goal } = held;
        const { stand, next } = standingOf(goal);
        if (stand !== "open") return yield* refuse(MEASURE, (yield* awaitsYes(id)) ?? next);
        const site = yield* siteOf(MEASURE, thread);
        return yield* measure(MEASURE, id, site, goal, goal, change);
      }),
  });

  for (const { id, numberGoal: held } of yield* store.listThreads) {
    if (held?.measuring === undefined) continue;
    const { measuring: cut, ...goal } = held;
    yield* Effect.forkIn(
      settle(id, cut.jobId, goal.readings.length === 0 ? undefined : goal).pipe(
        Effect.andThen(
          runtimes.sendNotice(
            id,
            `goal:${cut.jobId}`,
            { text: unread(goal, { kind: "lost" }), wordsFrom: [] },
            { steer: false },
          ),
        ),
        Effect.ignore,
      ),
      scope,
    );
  }

  return [setGoal, measureGoal] satisfies ReadonlyArray<AppToolDefinition>;
});

export const NumberGoalAppToolsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    yield* registry.register(yield* makeNumberGoalTools);
  }),
);
