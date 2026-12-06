import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { HOST_MODE_FLAG, OWNED_WALKER_FLAG } from "@gram/server/host/launch-args";

const same = (a: string, b: string) => {
  if (resolve(a) === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * Which of the files the app ships its first argument asks it to run: its `host` (by its path or
 * `--gram-host`) or one of its `others` (the owned-home walker, the native probe), by its path, or
 * undefined for the app itself. Never any other file.
 */
export const shippedTarget = (
  first: string | undefined,
  host: string,
  others: ReadonlyArray<string>,
): string | undefined => {
  if (first === undefined) return undefined;
  if (first === HOST_MODE_FLAG || same(first, host)) return host;
  return others.find((other) => same(first, other));
};

/** What a launch of the packaged binary runs. */
export type Launch =
  | { readonly run: "app" }
  | { readonly run: "file"; readonly target: string }
  | { readonly run: "refuse"; readonly why: string };

/**
 * What the launch with `argv` (`process.argv`) runs: the app, one of the files it ships, or nothing.
 * A launch carrying `OWNED_WALKER_FLAG` runs the `walker` with a profile of its own
 * (`--user-data-dir`) or nothing, never the app; the `walker` runs only with that switch.
 */
export const launchOf = (
  argv: ReadonlyArray<string>,
  files: { readonly host: string; readonly walker: string; readonly probe: string },
): Launch => {
  const target = shippedTarget(argv[1], files.host, [files.walker, files.probe]);
  const forWalker = argv.includes(OWNED_WALKER_FLAG);
  if (forWalker !== (target === files.walker))
    return {
      run: "refuse",
      why: forWalker
        ? "launched for the owned-home walker, but not on the walker this app ships"
        : "the owned-home walker runs only with its switch",
    };
  if (forWalker && !argv.some((arg) => arg.startsWith("--user-data-dir=")))
    return { run: "refuse", why: "the owned-home walker runs only with a profile of its own" };
  return target === undefined ? { run: "app" } : { run: "file", target };
};
