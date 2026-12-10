import { constants } from "node:fs";
import { appendFile, open, rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import * as Effect from "effect/Effect";

import { holdStoreInUse, withInstallLock } from "./copilot-tree.ts";

const inside = async (target: string, log: string, holdMs: string) => {
  const marker = `${target}/inside`;
  try {
    await (await open(marker, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)).close();
    await appendFile(log, `entered ${process.pid}\n`);
  } catch {
    await appendFile(log, `overlap ${process.pid}\n`);
    return;
  }
  await sleep(Number(holdMs));
  await rm(marker, { force: true });
  await appendFile(log, `left ${process.pid}\n`);
};

/**
 * A second Gram process, for tests: `install <store> <log> <holdMs>` takes the store's install lock,
 * marks itself inside (failing to if another holder is inside too), holds it for `holdMs` and logs
 * `entered`, `overlap` or `left` (printing `waiting` if it had to); `hold-install <store>` and `hold-in-use <store>` take the
 * install lock or mark the store in use, print `held`, and keep it until killed.
 */
export const runTreeChild = async (
  mode: string,
  target: string,
  log = "",
  holdMs = "0",
): Promise<void> => {
  if (mode === "install")
    await Effect.runPromise(
      withInstallLock(
        target,
        Effect.promise(() => inside(target, log, holdMs)),
        { waiting: () => process.stdout.write("waiting\n") },
      ),
    );
  if (mode === "hold-install")
    await Effect.runPromise(
      withInstallLock(
        target,
        Effect.promise(async () => {
          process.stdout.write("held\n");
          await sleep(10 * 60_000);
        }),
      ),
    );
  if (mode === "hold-in-use")
    await Effect.runPromise(
      Effect.scoped(
        holdStoreInUse(target).pipe(
          Effect.andThen(
            Effect.promise(async () => {
              process.stdout.write("held\n");
              await sleep(10 * 60_000);
            }),
          ),
        ),
      ),
    );
};

await runTreeChild(...(process.argv.slice(2) as [string, string, string?, string?]));
