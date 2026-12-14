import type { AgentEvent, AgentFailure, ThreadId, HostId, AgentUnavailable } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentAdapter, FakeAgentControl, type FakeSession } from "./fake-agent.ts";
import { LIMIT_RESUME_DELAY_MS, LIMIT_RESUME_JITTER_MS } from "./limit-wait.ts";
import { waitFor, makeRuntimeTestLayer } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import { AgentHosts } from "./agent-hosts.ts";
import { WorkerHosts } from "../host/worker-host.ts";

/** 11:00 in Oslo; Claude's message below says the limit lifts at 12:50 there. */
export const NOW = Date.parse("2026-10-15T09:00:00Z");
export const RESET = Date.parse("2026-10-15T10:50:00Z");
/** Past every first-batch resume: the reset, the delay and the most jitter. */
export const FIRST_BATCH = RESET + LIMIT_RESUME_DELAY_MS + LIMIT_RESUME_JITTER_MS + 1;

export const CLAUDE_LIMIT: Extract<AgentEvent, { type: "turnEnd" }> = {
  type: "turnEnd",
  reason: "error",
  error: "You've hit your session limit · resets 12:50pm (Europe/Oslo)",
  failure: { kind: "rateLimit", httpStatus: 429, code: "rate_limit", retryable: true },
};
export const BARE_429: AgentFailure = { kind: "rateLimit", httpStatus: 429, retryable: true };

export const settle = Effect.gen(function* () {
  for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
});

/** The thread's session once the runtime has opened one. */
export const sessionOf = (threadId: ThreadId) =>
  FakeAgentControl.pipe(
    Effect.flatMap((fake) =>
      waitFor(
        "session",
        fake.latest(threadId).pipe(
          Effect.exit,
          Effect.map((exit) => (Exit.isSuccess(exit) ? exit.value : undefined)),
        ),
      ),
    ),
  );

export const texts = (session: FakeSession) => session.sent.map((input) => input.text);

/**
 * Every message the thread's sessions were sent, oldest first: a wait outlasts the idle timer, so
 * the resume reopens the conversation in a session of its own.
 */
export const sentTo = (threadId: ThreadId) =>
  FakeAgentControl.pipe(
    Effect.map((fake) =>
      fake.sessions
        .filter((session) => session.options.threadId === threadId)
        .flatMap((session) => texts(session)),
    ),
  );

export const waitSent = (threadId: ThreadId, count: number) =>
  waitFor(`${count} sent`, sentTo(threadId).pipe(Effect.map((sent) => sent.length === count)));

export const waitStatus = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    return yield* waitFor(
      `status ${status}`,
      runtimes.status(threadId).pipe(Effect.map((s) => s === status)),
    );
  });

let threadCount = 0;
/**
 * A fixed id for each thread the file creates. A thread's resume jitter comes from its id, from 0
 * to `LIMIT_RESUME_JITTER_MS`, and at 0 an early release resumes it at once: random ids made about
 * one run in 10,000 fail where a test reads the wait between that release and its resume.
 */
export const nextThreadId = () =>
  `00000000-0000-4000-8000-${(++threadCount).toString(16).padStart(12, "0")}` as ThreadId;

/** A thread mid-way through the user's first turn, "one". */
export const running = (role?: "orchestrator", hostId?: HostId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const thread = yield* runtimes.create({
      id: nextThreadId(),
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo", ...(hostId === undefined ? {} : { hostId }) },
      input: { text: "one" },
      ...(role === undefined ? {} : { role }),
    });
    const session = yield* sessionOf(thread.id);
    yield* waitFor(
      "first send",
      Effect.sync(() => session.sent.length === 1),
    );
    return { thread, session };
  });

/** The thread's current turn stops on `end`, and the adapter reports idle as Claude's and Codex's do. */
export const fail = (threadId: ThreadId, end: AgentEvent) =>
  sessionOf(threadId).pipe(
    Effect.flatMap((session) => session.emit(end, { type: "status", status: "idle" })),
    Effect.andThen(settle),
  );

/** The thread's current turn completes. */
export const complete = (threadId: ThreadId) =>
  sessionOf(threadId).pipe(Effect.flatMap((session) => session.completeTurn()));

export const waitOf = (threadId: ThreadId) =>
  ThreadStore.pipe(
    Effect.flatMap((store) => store.getThread(threadId)),
    Effect.map((thread) => thread.limitWait),
  );

/** Public account metadata changes independently of processes already open on the old login. */
export const loginLayer = (
  current: () => string | undefined,
  probe: Effect.Effect<string | undefined, AgentUnavailable> = Effect.sync(current),
  joined?: HostId | ReadonlyArray<HostId>,
) =>
  makeRuntimeTestLayer(
    undefined,
    undefined,
    undefined,
    Layer.effectContext(
      Effect.gen(function* () {
        const hosts = yield* AgentHosts;
        const control = yield* FakeAgentControl;
        return Context.make(
          AgentHosts,
          AgentHosts.of({
            get: (kind) =>
              hosts.get(kind).pipe(
                Effect.map((host) => ({
                  ...host,
                  readAccountScope: probe,
                  open: (options) => {
                    const accountScope = current();
                    return host.open(options).pipe(
                      Effect.map((session) => ({
                        ...session,
                        events: session.events.pipe(
                          Stream.map((event) =>
                            event.type === "identity" && accountScope !== undefined
                              ? { ...event, accountScope }
                              : event,
                          ),
                        ),
                      })),
                    );
                  },
                })),
              ),
          }),
        ).pipe(Context.add(FakeAgentControl, control));
      }),
    ).pipe(Layer.provide(FakeAgentAdapter)),
    undefined,
    joined === undefined
      ? undefined
      : Layer.effect(
          WorkerHosts,
          Effect.gen(function* () {
            const base = yield* WorkerHosts;
            return WorkerHosts.fromHosts(
              base.local,
              (typeof joined === "string" ? [joined] : joined).map((id) => ({
                ...base.local,
                id,
                git: { ...base.local.git, present: () => Effect.succeed(true) },
              })),
              undefined,
              yield* ThreadStore,
              () => true,
            );
          }),
        ).pipe(Layer.provide(WorkerHosts.layerLocalForTests)),
  );

/** Past the first batch of an early release: its jitter, at most. */
export const EARLY_FIRST_BATCH = LIMIT_RESUME_JITTER_MS + 1;

export const antigravityWorker = (model: string) =>
  ThreadRuntimes.pipe(
    Effect.flatMap((runtimes) =>
      runtimes.create({
        id: nextThreadId(),
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        model: { agent: "antigravity", model },
        input: { text: "work" },
      }),
    ),
  );
