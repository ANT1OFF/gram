import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import * as Effect from "effect/Effect";

const FILE = "companion-threads.json";
const MAX = 200;

/**
 * The threads the companion started over its own socket (a focus's thread), which it may reach
 * though they belong to no workspace. Kept in the data folder, so a focus outlives a restart; the
 * newest `MAX` are kept.
 */
export const companionThreads = (dataDir: string) =>
  Effect.gen(function* () {
    const file = join(dataDir, FILE);
    const ids = yield* Effect.promise(() =>
      readFile(file, "utf8")
        .then((text): unknown => JSON.parse(text))
        .then((parsed) =>
          Array.isArray(parsed)
            ? parsed.filter((each): each is string => typeof each === "string")
            : [],
        )
        .catch((): string[] => []),
    );
    return {
      has: (id: string): boolean => ids.includes(id),
      add: (id: string) =>
        Effect.promise(async () => {
          if (ids.includes(id)) return;
          ids.push(id);
          ids.splice(0, Math.max(0, ids.length - MAX));
          await mkdir(dirname(file), { recursive: true });
          await writeFile(`${file}.tmp`, JSON.stringify(ids));
          await rename(`${file}.tmp`, file);
        }),
    };
  });
