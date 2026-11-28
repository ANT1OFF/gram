import { resolve } from "node:path";

const held = new Map<string, Promise<unknown>>();

/**
 * Runs `run` once no other `withFolderLock` on the same folder on this machine is running, in the
 * order they were asked: what places a file in a shared folder counts its quota and places it
 * holding this, so a sync's write and an attachment's copy can't both pass one count.
 */
export const withFolderLock = <A>(folder: string, run: () => Promise<A>): Promise<A> => {
  const key = resolve(folder);
  const before = held.get(key) ?? Promise.resolve();
  const turn = before.then(run, run);
  const settled = turn.then(
    () => undefined,
    () => undefined,
  );
  held.set(key, settled);
  void settled.then(() => {
    if (held.get(key) === settled) held.delete(key);
  });
  return turn;
};
