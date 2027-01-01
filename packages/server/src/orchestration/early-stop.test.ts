// What a worker that ends a turn without a report is sent: a continuation while its work is plainly
// open, bounded; the ask for its report once it looks finished; nothing while it waits.
import { describe, expect, it } from "@effect/vitest";
import type { GitState, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import {
  CONTINUE_MAX,
  type CONTINUE_SAME_MAX,
  earlyStopStep,
  type EarlyStopNudge,
  openWorkOf,
  wrapUpText,
} from "./early-stop.ts";
import { inServer } from "./service-kit.ts";
import {
  completeTurn,
  openOrchestrator,
  outboxOf,
  publishGit,
  settle,
  spawn,
  stallGit,
  waitReal,
  waitSent,
} from "./test-harness.ts";

const clean: GitState = {
  repo: true,
  worktree: true,
  head: "a".repeat(40),
  changesToken: "t0",
  changedFiles: 0,
  behindBase: 0,
  aheadBase: 0,
  conflicts: false,
};

const open = (head: string) =>
  openWorkOf({ git: { ...clean, head, changedFiles: 2 }, hasPr: false });

const step = (status: "todo" | "blocked") => ({
  id: status as never,
  text: status,
  status,
  source: "agent" as const,
});

const plan = (steps: ReadonlyArray<ReturnType<typeof step>>) => ({
  goal: "",
  steps,
  basis: "",
  updatedAt: 0,
  updatedBy: "agent" as const,
});

/** Runs silent stops through `earlyStopStep`, carrying its nudge as the service does. */
const run = (stops: ReadonlyArray<{ head: string; inputAt?: number }>) => {
  let nudge: EarlyStopNudge | undefined;
  return stops.map(({ head, inputAt = 1 }) => {
    const next = earlyStopStep("ended", open(head), nudge, inputAt);
    nudge = next.nudge;
    return next.kind;
  });
};

describe("openWorkOf", () => {
  it("reads open plan steps, uncommitted and unpushed work and a missing PR", () => {
    expect(openWorkOf({ git: clean, hasPr: false })).toBeUndefined();
    expect(
      openWorkOf({ git: { ...clean, aheadBase: 2, changedFiles: 3 }, hasPr: false }),
    ).toMatchObject({ uncommitted: 3, unpushed: 2, noPr: true });
    expect(
      openWorkOf({
        git: { ...clean, aheadBase: 2, upstream: "synced", headOnRemote: true },
        hasPr: true,
      }),
    ).toBeUndefined();
  });

  it("shows none for a plan with a blocked step, which wants a report", () => {
    expect(openWorkOf({ plan: plan([step("todo")]), hasPr: false })?.steps).toEqual(["todo"]);
    expect(
      openWorkOf({ plan: plan([step("todo"), step("blocked")]), hasPr: false }),
    ).toBeUndefined();
  });
});

type Twice<T extends 2> = T;
export type RepeatLimit = Twice<typeof CONTINUE_SAME_MAX>;

describe("earlyStopStep", () => {
  it("sends on at most twice in a row while the work stays the same, then asks", () => {
    expect(run([{ head: "a" }, { head: "a" }, { head: "a" }])).toEqual([
      "continue",
      "continue",
      "ask",
    ]);
  });

  it("stops sending on after CONTINUE_MAX however the work moves", () => {
    const heads = Array.from({ length: CONTINUE_MAX + 1 }, (_, n) => ({ head: `h${n}` }));
    expect(run(heads)).toEqual([...Array<string>(CONTINUE_MAX).fill("continue"), "ask"]);
  });

  it("starts the count again after input from the orchestrator or the user", () => {
    expect(run([{ head: "a" }, { head: "a" }, { head: "a", inputAt: 2 }])).toEqual([
      "continue",
      "continue",
      "continue",
    ]);
  });

  it("asks a stopped worker, and one with nothing open, for its report", () => {
    expect(earlyStopStep("stopped", open("a"), undefined, 1).kind).toBe("ask");
    expect(earlyStopStep("ended", undefined, undefined, 1)).toMatchObject({
      kind: "ask",
      text: wrapUpText("ended"),
    });
  });
});

/** Everything `threadId`'s sessions were sent, in order. */
const sentTo = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const fake = yield* FakeAgentControl;
    return fake.sessions
      .filter((session) => session.options.threadId === threadId)
      .flatMap((session) => session.sent.map((input) => input.text));
  });

const PLAN = {
  goal: "Mail",
  steps: [
    { text: "Parser", status: "done" },
    { text: "Retry loop", status: "doing" },
    { text: "Open the PR", status: "todo" },
  ],
};

describe.skipIf(!hasGit)("a worker that ends a turn without a report", () => {
  it.effect(
    "is sent on with its open plan steps, twice, then asked to report, and the digest says so",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session } = yield* openOrchestrator(world);
          const orchestrator = session.options.threadId;
          const a = yield* spawn(session, { feature: "mail", title: "Mail" });
          yield* a.session.callTool("set_plan", PLAN);
          yield* completeTurn(a.session);
          let worker = yield* waitSent(a.thread.id, 2);
          expect(worker.sent[1]!.text).toContain('plan steps "Retry loop", "Open the PR"');
          expect(worker.sent[1]!.text).toContain("Carry on with it.");
          yield* completeTurn(worker);
          worker = yield* waitSent(a.thread.id, 3);
          expect(worker.sent[2]!.text).toContain("Carry on with it.");
          yield* completeTurn(worker);
          worker = yield* waitSent(a.thread.id, 4);
          expect(worker.sent[3]!.text).toContain("after 2 reminders to carry on");
          expect(worker.sent[3]!.text).toContain("Call `report` now");
          // The orchestrator heard nothing while Gram sent it on.
          expect(session.sent).toHaveLength(1);
          yield* completeTurn(worker);
          yield* TestClock.adjust("60 seconds");
          const digest = (yield* waitSent(orchestrator, 2)).sent[1]!.text;
          expect(digest).toContain("ended its turn without reporting");
          expect(digest).toContain("Gram sent it on 2 times");
          expect(digest).toContain("then asked it for a report");
          yield* settle;
          expect(yield* sentTo(a.thread.id)).toHaveLength(4);
        }),
      ),
  );

  it.effect("is sent on with its uncommitted files and the missing pull request", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* publishGit(world, a.thread, { changedFiles: 3, aheadBase: 1 });
        yield* completeTurn(a.session);
        const worker = yield* waitSent(a.thread.id, 2);
        expect(worker.sent[1]!.text).toContain("3 files not committed");
        expect(worker.sent[1]!.text).toContain("1 commit not pushed");
        expect(worker.sent[1]!.text).toContain("no pull request yet");
      }),
    ),
  );

  it.effect("is asked for its report when its plan is done and its checkout clean", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* a.session.callTool("set_plan", {
          goal: "Mail",
          steps: [{ text: "Parser", status: "done" }],
        });
        yield* completeTurn(a.session);
        const worker = yield* waitSent(a.thread.id, 2);
        expect(worker.sent[1]!.text).toBe(wrapUpText("ended"));
        expect(worker.sent[1]!.text).not.toContain("Don't start new work");
      }),
    ),
  );

  it.effect("is sent nothing while it waits on a wake it set, open work or not", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* a.session.callTool("set_plan", PLAN);
        yield* a.session.callTool("schedule_wake", { inMinutes: 30, note: "check CI" });
        yield* completeTurn(a.session);
        yield* settle;
        expect(yield* sentTo(a.thread.id)).toHaveLength(1);
      }),
    ),
  );

  it.effect("is sent nothing while its question is open, open work or not", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* a.session.callTool("set_plan", PLAN);
        yield* a.session.callTool("ask_question", { question: "IMAP or POP?" });
        yield* completeTurn(a.session);
        yield* settle;
        expect(yield* sentTo(a.thread.id)).toHaveLength(1);
      }),
    ),
  );

  it.effect("is not sent on once its orchestrator has written to it since the turn ended", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session } = yield* openOrchestrator(world);
        const a = yield* spawn(session, { feature: "mail", title: "Mail" });
        yield* a.session.callTool("set_plan", PLAN);
        yield* settle;
        // The service hears of the turn end only after the orchestrator's message is in.
        const release = yield* stallGit(world, a.thread);
        yield* a.session.completeTurn();
        yield* TestClock.adjust("1 second");
        yield* session.callTool("send_message", { threadId: a.thread.id, text: "Use POP." });
        yield* release;
        yield* waitReal(
          "the service to hear of the turn end",
          outboxOf(a.thread.workspaceId as never).pipe(
            Effect.map((outbox) => (outbox.workers[a.thread.id]?.turnEnds ?? 0) > 0),
          ),
        );
        yield* settle;
        const texts = yield* sentTo(a.thread.id);
        expect(texts.at(-1)).toBe("Use POP.");
        expect(texts.filter((text) => text.startsWith("Your turn ended"))).toEqual([]);
      }),
    ),
  );
});
