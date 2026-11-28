import * as Effect from "effect/Effect";
import { resolve } from "node:path";

const held = new Map<string, Promise<unknown>>();

/**
 * Takes `folder`'s lock once no other holder of it on this machine has it, in the order asked, and
 * answers what gives it back: what places a file in a shared folder counts its quota and places it
 * holding this, so a sync's write and an attachment's copy can't both pass one count.
 */
export const acquireFolderLock = (folder: string): Promise<() => void> => {
  const key = resolve(folder);
  const before = held.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((done) => {
    release = done;
  });
  const turn = before.then(
    () => undefined,
    () => undefined,
  );
  const settled = turn.then(() => mine);
  held.set(key, settled);
  void settled.then(() => {
    if (held.get(key) === settled) held.delete(key);
  });
  return turn.then(() => release);
};

/** Runs `run` holding `folder`'s lock (`acquireFolderLock`). */
export const withFolderLock = async <A>(folder: string, run: () => Promise<A>): Promise<A> => {
  const release = await acquireFolderLock(folder);
  try {
    return await run();
  } finally {
    release();
  }
};

/** Runs `effect` holding `folder`'s lock, given back however it ends. */
export const lockedFolder = <A, E, R>(
  folder: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.promise(() => acquireFolderLock(folder)),
    () => effect,
    (release) => Effect.sync(release),
  );
