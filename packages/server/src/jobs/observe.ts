import type { WorkerEvent } from "@gram/contracts";
import { isStrictlyInside, realPathSync } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { watch } from "node:fs";
import { lstat, type FileHandle } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { openOutside } from "../fs/files.ts";
import { insideSecret, realSecretPaths, refuseSecretNow } from "../fs/secret-paths.ts";
import { adoptableIdentity, type AdoptionScope } from "./adoption.ts";
import { waitForPidLoss } from "./pid-exit.ts";
import { inside } from "./process.ts";

const invalid = () => new Error("Cannot watch this target");

const contains = async (file: FileHandle, size: number, marker: string) => {
  const needle = Buffer.from(marker);
  const buf = Buffer.alloc(65536 + needle.length);
  let overlap = 0;
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(buf, overlap, Math.min(65536, size - offset), offset);
    if (!bytesRead) break;
    const block = buf.subarray(0, overlap + bytesRead);
    if (block.includes(needle)) return true;
    overlap = Math.min(needle.length - 1, block.length);
    block.copy(buf, 0, block.length - overlap);
    offset += bytesRead;
  }
  return false;
};

const entryAt = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });

const existingParent = async (root: string, path: string) => {
  let parent = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    const next = resolve(parent, part);
    const entry = await entryAt(next);
    if (!entry) break;
    if (!entry.isDirectory()) throw invalid();
    parent = next;
  }
  return parent;
};

const fileMatches = (
  root: string,
  path: string,
  marker: string | undefined,
  secrets: readonly string[],
  checked: { version?: string },
) =>
  Effect.gen(function* () {
    const entry = yield* Effect.tryPromise(() => entryAt(path));
    if (!entry) return false;
    if (!entry.isFile() || entry.nlink !== 1) return yield* Effect.fail(invalid());
    const file = yield* openOutside(
      path,
      {},
      (real) => real === path && isStrictlyInside(root, real),
      { regularFile: true },
    );
    yield* refuseSecretNow(file, path, secrets);
    const stat = yield* Effect.tryPromise(() => file.stat({ bigint: true }));
    if (stat.nlink !== 1n) return yield* Effect.fail(invalid());
    if (marker === undefined) return true;
    const version = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join("/");
    if (version === checked.version) return false;
    const found = yield* Effect.tryPromise(() => contains(file, Number(stat.size), marker));
    checked.version = version;
    return found;
  }).pipe(Effect.scoped);

type Admit = (parent: string) => Effect.Effect<unknown, unknown>;

const fileEvent = (
  root: string,
  path: string,
  marker: string | undefined,
  secrets: readonly string[],
  checked: { version?: string },
  wait: boolean,
  admit?: Admit,
) =>
  Effect.gen(function* () {
    const parent = yield* Effect.tryPromise(() => existingParent(root, path));
    if (admit) yield* admit(parent);
    const signals = yield* Queue.sliding<void>(1);
    if (wait) {
      const name = relative(parent, path).split(sep)[0];
      const signal = () => Queue.offerUnsafe(signals, undefined);
      yield* Effect.acquireRelease(
        Effect.try(() =>
          watch(parent, (_event, changed) => {
            if (!changed || changed === name) signal();
          }).on("error", signal),
        ),
        (watcher) => Effect.sync(() => watcher.close()),
      ).pipe(Effect.ignore);
    }
    if (yield* fileMatches(root, path, marker, secrets, checked)) return true;
    if (wait) yield* Queue.take(signals).pipe(Effect.timeoutOption("6 seconds"));
    return false;
  }).pipe(Effect.scoped);

export const observeTarget = (request: {
  readonly root: string;
  readonly target: WorkerEvent;
  readonly secrets: readonly string[];
  readonly baseline?: string;
  readonly adoption?: AdoptionScope;
  readonly admit?: Admit;
}) =>
  Effect.gen(function* () {
    const { target, secrets, baseline } = request;
    const root = yield* Effect.try(() => realPathSync(request.root));
    if (target.kind === "processExited") {
      if (baseline !== undefined) {
        yield* waitForPidLoss(target.pid, baseline);
        return "lost";
      }
      const identity = yield* adoptableIdentity(target.pid, root, request.adoption);
      if (!identity) return yield* Effect.fail(invalid());
      return identity;
    }
    const path = yield* Effect.try(() => inside(root, resolve(root, target.path)));
    if (!isStrictlyInside(root, path) || insideSecret(path, realSecretPaths(secrets)))
      return yield* Effect.fail(invalid());
    const marker = target.kind === "fileContains" ? target.marker : undefined;
    const checked = {};
    while (true) {
      if (
        yield* fileEvent(
          root,
          path,
          marker,
          secrets,
          checked,
          baseline !== undefined,
          request.admit,
        )
      )
        return "matched";
      if (baseline === undefined) return "pending";
    }
  });
