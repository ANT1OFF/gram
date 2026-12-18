import * as Effect from "effect/Effect";
import { spawn } from "node:child_process";
import { processIdentity } from "./adoption.ts";

const observe = `
import os, select, sys
pid = int(sys.argv[1])
if hasattr(os, "pidfd_open"):
    fd = os.pidfd_open(pid)
    print("ready", flush=True)
    select.select([fd, 0], [], [])
else:
    k = select.kqueue()
    k.control([select.kevent(pid, filter=select.KQ_FILTER_PROC, flags=select.KQ_EV_ADD, fflags=select.KQ_NOTE_EXIT),
               select.kevent(0, filter=select.KQ_FILTER_READ, flags=select.KQ_EV_ADD)], 0)
    print("ready", flush=True)
    k.control(None, 1)
`;

/** A non-child has no wait status. A process event only tells us when to check its identity. */
export const waitForPidLoss = (pid: number, identity: string) =>
  Effect.gen(function* () {
    if ((yield* processIdentity(pid)) !== identity) return;
    const ready = Promise.withResolvers<boolean>();
    const ended = Promise.withResolvers<void>();
    const done = () => {
      ready.resolve(false);
      ended.resolve();
    };
    yield* Effect.acquireRelease(
      Effect.try(() => {
        const child = spawn("/usr/bin/python3", ["-I", "-S", "-B", "-c", observe, String(pid)], {
          env: {},
          cwd: "/",
          stdio: ["pipe", "pipe", "ignore"],
        });
        child.once("error", done);
        child.once("exit", done);
        child.stdout.once("data", () => ready.resolve(true));
        return child;
      }),
      (watcher) =>
        Effect.sync(() => {
          watcher.stdin.destroy();
          if (watcher.exitCode === null && watcher.signalCode === null) watcher.kill();
        }),
    );
    const armed = yield* Effect.promise(() => ready.promise).pipe(
      Effect.timeoutOrElse({ duration: "3 seconds", orElse: () => Effect.succeed(false) }),
    );
    if (armed && (yield* processIdentity(pid)) === identity)
      yield* Effect.promise(() => ended.promise);
  }).pipe(
    Effect.scoped,
    Effect.ignore,
    Effect.andThen(
      Effect.gen(function* () {
        while ((yield* processIdentity(pid)) === identity) yield* Effect.sleep(3000);
      }),
    ),
  );
