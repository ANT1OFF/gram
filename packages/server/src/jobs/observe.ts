import { InvalidState, type WorkerEvent } from "@gram/contracts";
import { isStrictlyInside, realPathSync } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Option from "effect/Option";
import { setTimeout as delay } from "node:timers/promises";
import { watch, type BigIntStats } from "node:fs";
import { lstat, type FileHandle } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { openOutside } from "../fs/files.ts";
import { insideSecret, realSecretPaths, refuseSecretNow } from "../fs/secret-paths.ts";
import { adoptableIdentity, type AdoptionScope } from "./adoption.ts";
import { waitForPidLoss } from "./pid-exit.ts";
import { inside } from "./process.ts";

const invalid = () => new Error("Cannot watch this target");

const replaced = new InvalidState({ message: "File replaced while opening" });
const maxScan = 16 * 1024 * 1024;
type Cursor = { last?: { id: string; size: number; version: string } };

const contains = async (file: FileHandle, stat: BigIntStats, marker: string, cursor: Cursor) => {
  const id = [stat.dev, stat.ino].join("/");
  const size = Number(stat.size);
  const version = [stat.ctimeNs, stat.mtimeNs].join("/");
  const last = cursor.last;
  if (last?.id === id && last.size === size && last.version === version) return false;
  const needle = Buffer.from(marker);
  const buf = Buffer.alloc(65536 + needle.length);
  let overlap = 0;
  const resume = last?.id === id && size > last.size ? last.size - needle.length + 1 : 0;
  let offset = Math.max(0, size - maxScan, resume);
  while (offset < size) {
    const { bytesRead } = await file.read(buf, overlap, Math.min(65536, size - offset), offset);
    if (!bytesRead) return false;
    const block = buf.subarray(0, overlap + bytesRead);
    if (block.includes(needle)) return true;
    overlap = Math.min(needle.length - 1, block.length);
    block.copy(buf, 0, block.length - overlap);
    offset += bytesRead;
  }
  cursor.last = { id, size, version };
  return false;
};

const entryAt = (path: string) =>
  lstat(path, { bigint: true }).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });

const existingParent = async (root: string, path: string) => {
  let parent = root;
  let entry = await entryAt(root);
  if (!entry?.isDirectory()) throw invalid();
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    const next = resolve(parent, part);
    const child = await entryAt(next);
    if (!child) break;
    if (!child.isDirectory()) throw invalid();
    entry = child;
    parent = next;
  }
  return { parent, id: [entry.dev, entry.ino].join("/") };
};

const fileMatches = (
  root: string,
  path: string,
  marker: string | undefined,
  secrets: readonly string[],
  cursor: Cursor,
) =>
  Effect.gen(function* () {
    const entry = yield* Effect.tryPromise(() => entryAt(path));
    if (!entry) {
      delete cursor.last;
      return false;
    }
    if (!entry.isFile() || entry.nlink !== 1n) return yield* Effect.fail(invalid());
    const file = yield* openOutside(
      path,
      {},
      (real) => real === path && isStrictlyInside(root, real),
      { regularFile: true, changed: replaced },
    ).pipe(
      Effect.catch((error) =>
        error._tag === "NotFound" || error === replaced
          ? Effect.succeed(undefined)
          : Effect.fail(error),
      ),
    );
    if (!file) {
      delete cursor.last;
      return false;
    }
    yield* refuseSecretNow(file, path, secrets);
    const stat = yield* Effect.tryPromise(() => file.stat({ bigint: true }));
    if (stat.nlink === 0n) return false;
    if (stat.nlink !== 1n) return yield* Effect.fail(invalid());
    if (marker === undefined) return true;
    return yield* Effect.tryPromise(() => contains(file, stat, marker, cursor));
  }).pipe(Effect.scoped);

type Admit = (parent: string) => Effect.Effect<unknown, unknown>;

const fileEvent = (
  root: string,
  path: string,
  marker: string | undefined,
  secrets: readonly string[],
  cursor: Cursor,
  wait: boolean,
  admit?: Admit,
) =>
  Effect.gen(function* () {
    const parentNow = Effect.tryPromise(() => existingParent(root, path));
    const { parent, id } = yield* parentNow;
    if (admit) yield* admit(parent);
    const signals = yield* Queue.sliding<void>(1);
    let broken = false;
    if (wait) {
      const name = relative(parent, path).split(sep)[0];
      const signal = () => Queue.offerUnsafe(signals, undefined);
      yield* Effect.acquireRelease(
        Effect.try(() =>
          watch(parent, (_event, changed) => {
            if (!changed || changed === name) signal();
          }).on("error", () => {
            broken = true;
            signal();
          }),
        ),
        (watcher) => Effect.sync(() => watcher.close()),
      ).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            broken = true;
          }),
        ),
      );
    }
    while (true) {
      const now = yield* parentNow;
      if (now.parent !== parent || now.id !== id) return false;
      if (parent === dirname(path) && (yield* fileMatches(root, path, marker, secrets, cursor)))
        return true;
      if (!wait) return false;
      const event = yield* Queue.take(signals).pipe(Effect.timeoutOption("6 seconds"));
      if (Option.isSome(event)) {
        yield* Effect.promise((signal) => delay(125, undefined, { signal }));
        yield* Queue.poll(signals);
      }
      if (broken) return false;
    }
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
    const cursor: Cursor = {};
    while (true) {
      if (
        yield* fileEvent(root, path, marker, secrets, cursor, baseline !== undefined, request.admit)
      )
        return "matched";
      if (baseline === undefined) return "pending";
    }
  });
