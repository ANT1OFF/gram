import { existsSync } from "node:fs";
import { InvalidState, type KeybindingOverrides, type KeybindingsState } from "@gram/contracts";
import { isWatchLimitError } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { ServerConfig } from "../../config.ts";
import { EventHub } from "../../events/event-hub.ts";
import {
  parseKeybindings,
  readKeybindings,
  watchKeybindings,
  writeKeybindings,
} from "../../keybindings/keybindings.ts";
import { ActingPerson, personKey } from "../../embedding/person.ts";
import { ThreadStore, type ThreadStoreShape } from "../../persistence/thread-store.ts";
import type { Handlers } from "./common.ts";

/** `shared`, the server's `keybindings.json`, or in its place the shortcuts `person` saved. */
export const keybindingsFor = (
  store: Pick<ThreadStoreShape, "getPersonKeybindings">,
  person: string,
  shared: KeybindingsState,
): Effect.Effect<KeybindingsState> =>
  Effect.map(store.getPersonKeybindings(person), (own) =>
    own === undefined ? shared : { path: shared.path, bindings: own, problems: [] },
  );

/**
 * `keybindings.get` / `.set`, plus a `keybindings.changed` event whenever the file changes on disk.
 * Someone signed in through a proxy reads the file until they save shortcuts, which are theirs
 * alone and never written to it.
 */
export const keybindingsHandlers = Effect.gen(function* () {
  const { dataDir } = yield* ServerConfig;
  const hub = yield* EventHub;
  const store = yield* ThreadStore;
  const read = Effect.promise(() => readKeybindings(dataDir));

  if (existsSync(dataDir)) {
    const run = yield* FiberSet.makeRuntime();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        watchKeybindings(
          dataDir,
          () => {
            run(
              read.pipe(
                Effect.flatMap((keybindings) =>
                  hub.publish({ type: "keybindings.changed", keybindings }),
                ),
                Effect.onError((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : Effect.logError("keybindings watcher failed", cause),
                ),
              ),
            );
          },
          {
            onWatchFailed: (error) =>
              run(
                Effect.logWarning(
                  isWatchLimitError(error)
                    ? "keybindings.json is polled: the system's inotify limit is reached"
                    : "keybindings.json is polled: its folder couldn't be watched",
                ),
              ),
          },
        ),
      ),
      (stop) => Effect.sync(stop),
    );
  }

  const writeFile = (bindings: KeybindingOverrides) =>
    Effect.tryPromise({
      try: () => writeKeybindings(dataDir, bindings),
      catch: (error) =>
        new InvalidState({
          message: `Couldn't write keybindings.json: ${error instanceof Error ? error.message : String(error)}`,
        }),
    });
  const saveOwn = (person: string, given: KeybindingOverrides) =>
    Effect.gen(function* () {
      const { bindings, problems } = parseKeybindings(JSON.stringify({ bindings: given }));
      if (problems.length > 0) return yield* new InvalidState({ message: problems.join(" ") });
      yield* store.putPersonKeybindings(person, bindings);
      const keybindings = yield* keybindingsFor(store, person, yield* read);
      yield* hub.publishTo(person, { type: "keybindings.changed", keybindings });
      return keybindings;
    });

  return {
    "keybindings.get": () =>
      Effect.gen(function* () {
        const acting = yield* ActingPerson;
        const shared = yield* read;
        return acting === undefined
          ? shared
          : yield* keybindingsFor(store, personKey(acting), shared);
      }),
    "keybindings.set": ({ bindings }) =>
      Effect.gen(function* () {
        const acting = yield* ActingPerson;
        return yield* acting === undefined
          ? writeFile(bindings)
          : saveOwn(personKey(acting), bindings);
      }),
  } satisfies Partial<Handlers>;
});
