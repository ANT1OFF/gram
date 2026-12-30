import { ThreadNotFound, type ThreadSummary } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { GitStatePublisher } from "../../git/publisher.ts";
import { ThreadPorts } from "../../ports/service.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import type { Handlers } from "./common.ts";

/** Adds to a thread's summary what a window is shown beside it: git, ports and terminals. */
export const summaryAsShown = Effect.gen(function* () {
  const ports = yield* Effect.serviceOption(ThreadPorts);
  const publisher = yield* Effect.serviceOption(GitStatePublisher);
  return Effect.fnUntraced(function* (summary: ThreadSummary): Effect.fn.Return<ThreadSummary> {
    const git = Option.isNone(publisher)
      ? undefined
      : yield* publisher.value.stateForThread(summary.thread);
    const { id } = summary.thread;
    const listening = Option.isNone(ports) ? [] : ports.value.portsOf(id);
    const processes = Option.isNone(ports) ? [] : ports.value.terminalProcessesOf(id);
    return {
      ...summary,
      ...(git === undefined ? {} : { git }),
      ...(listening.length === 0 ? {} : { ports: listening }),
      ...(processes.length === 0 ? {} : { terminalProcesses: processes }),
    };
  });
});

/** `thread.summary`: one thread as the list of all of them has it. */
export const threadSummaryHandlers = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const asShown = yield* summaryAsShown;
  return {
    "thread.summary": ({ threadId }) =>
      Effect.gen(function* () {
        const summary = yield* runtimes.summaryOf(threadId);
        if (summary === undefined) return yield* new ThreadNotFound({ threadId });
        return yield* asShown(summary);
      }),
  } satisfies Partial<Handlers>;
});
