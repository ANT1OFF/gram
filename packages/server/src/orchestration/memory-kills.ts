import type { ThreadId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/**
 * Where a machine's memory kills are told: the kernel ended a process on the machine named
 * `machine` because the machine ran out of memory, seen at `at` (epoch ms, the server's clock),
 * once per fresh observation however many processes it ended. `busy` includes threads whose
 * commands ran on the machine between samples; leave it out when that isn't known. Whoever reads the
 * machine's memory reports them; whoever acts on them (turns for heavy steps) listens. One per
 * server: its default is shared by everything that reads it.
 */
export type MemoryKillListener = (
  machine: string,
  at: number,
  busy?: ReadonlyArray<ThreadId>,
) => Effect.Effect<void>;

export interface MemoryKillsShape {
  readonly report: MemoryKillListener;
  /** Adds a listener for the life of the scope it is added in. */
  readonly listen: (listener: MemoryKillListener) => Effect.Effect<void, never, Scope.Scope>;
}

export const makeMemoryKills = (): MemoryKillsShape => {
  const listeners = new Set<MemoryKillListener>();
  return {
    report: (machine, at, busy) =>
      Effect.forEach([...listeners], (listener) => listener(machine, at, busy), {
        discard: true,
      }),
    listen: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => listeners.add(listener)),
        () => Effect.sync(() => listeners.delete(listener)),
      ).pipe(Effect.asVoid),
  };
};

export const MemoryKills = Context.Reference<MemoryKillsShape>("@gram/server/MemoryKills", {
  defaultValue: makeMemoryKills,
});
