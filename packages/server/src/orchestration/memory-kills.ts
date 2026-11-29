import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/**
 * Where a machine's memory kills are told: the kernel ended a process on the machine named
 * `machine` because the machine ran out of memory, at `at` (epoch ms). Whoever reads the machine's
 * memory (its host's status) reports them; whoever acts on them (turns for heavy steps) listens.
 * One per server: its default is shared by everything that reads it.
 */
export interface MemoryKillsShape {
  readonly report: (machine: string, at: number) => Effect.Effect<void>;
  /** Adds a listener for the life of the scope it is added in. */
  readonly listen: (
    listener: (machine: string, at: number) => Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export const makeMemoryKills = (): MemoryKillsShape => {
  const listeners = new Set<(machine: string, at: number) => Effect.Effect<void>>();
  return {
    report: (machine, at) =>
      Effect.forEach([...listeners], (listener) => listener(machine, at), { discard: true }),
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
