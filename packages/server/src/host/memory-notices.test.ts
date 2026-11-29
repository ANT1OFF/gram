import { describe, expect, it } from "@effect/vitest";
import { HostId, ThreadId, type ServerEvent, type Thread } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import {
  commandThreadsOn,
  rememberClosedLane,
  rememberCommandResult,
} from "../runtime/command-activity.ts";
import { MessageAccumulator } from "../runtime/message-accumulator.ts";
import { makeMemoryNotices } from "./memory-notices.ts";

const host = HostId.make("m-worker");
const elsewhere = HostId.make("m-other");
const call = "command-1";
const returned = { type: "tool-output-error", toolCallId: call, errorText: "exit 137" } as const;

const command = (thread: string, commandHost = host) => {
  const accumulator = new MessageAccumulator(thread);
  accumulator.apply({
    type: "tool-input-available",
    toolCallId: call,
    toolName: "Bash",
    input: { command: "build" },
  });
  const lane = { accumulator, commandHost };
  return {
    threadId: ThreadId.make(thread),
    open: new Map([[thread, lane]]),
    lane,
    commandEnds: new Map<HostId, number>(),
  };
};

const threadOn = (id: ThreadId, hostId: HostId, parked = false) =>
  ({
    id,
    title: id,
    checkout: { kind: "worktree", path: "/fixture", branch: "fixture", hostId },
    parked,
  }) as unknown as Thread;

describe("memory notices for a sample window", () => {
  it.effect(
    "notifies a returned command and one streaming preliminary output without waking idle threads",
    () =>
      Effect.gen(function* () {
        const older = command("older");
        yield* rememberCommandResult(older, older.lane, returned);
        older.open.clear();
        yield* TestClock.adjust("5 seconds");
        const since = yield* Clock.currentTimeMillis;
        const finished = command("finished");
        const streaming = command("streaming");
        streaming.lane.accumulator.apply({
          type: "tool-output-available",
          toolCallId: call,
          output: "build started",
          preliminary: true,
        });
        const moved = command("moved");
        const remote = command("remote", elsewhere);
        const parked = command("parked");
        yield* TestClock.adjust("1 second");
        yield* rememberCommandResult(finished, finished.lane, returned);
        finished.lane.accumulator.apply(returned);
        finished.open.clear();
        yield* rememberClosedLane(moved, moved.lane);
        moved.open.clear();
        const busy = commandThreadsOn(
          [older, finished, streaming, moved, remote, parked],
          host,
          since,
        );
        expect(busy).toEqual([
          finished.threadId,
          streaming.threadId,
          moved.threadId,
          parked.threadId,
        ]);

        const toasts: Array<ServerEvent> = [];
        const notices: Array<{ threadId: ThreadId; steer: boolean | "only" | undefined }> = [];
        const notice = makeMemoryNotices({
          hub: { publish: (event) => Effect.sync(() => void toasts.push(event)) },
          store: {
            listThreads: Effect.succeed([
              threadOn(older.threadId, host),
              threadOn(finished.threadId, host),
              threadOn(streaming.threadId, host),
              threadOn(moved.threadId, elsewhere),
              threadOn(remote.threadId, elsewhere),
              threadOn(parked.threadId, host, true),
            ]),
            getWorkspace: () => Effect.die(new Error("no orchestration in this test")),
          },
          runtimes: {
            sendNotice: (threadId, _key, _input, options) =>
              Effect.sync(() => {
                notices.push({ threadId, steer: options?.steer });
                return { queued: false, steered: true, replaced: false };
              }),
          },
          orchestration: undefined,
        });
        yield* notice({
          id: host,
          machine: "worker-fixture",
          count: 2,
          at: since + 1_000,
          fresh: true,
          busy,
        });
        expect(toasts).toMatchObject([{ type: "notify", threadId: finished.threadId }]);
        expect(notices).toEqual([
          { threadId: finished.threadId, steer: "only" },
          { threadId: streaming.threadId, steer: "only" },
        ]);
      }),
  );
});
