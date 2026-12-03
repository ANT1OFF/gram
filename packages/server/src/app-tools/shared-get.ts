import { AppToolError, type Thread, type ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { relative, sep } from "node:path";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { type SharedPlaces, sharedHere } from "../shared/copy-status.ts";
import type { SharedFoldersShape } from "../shared/shared-folders.ts";
import { sharedPathOf } from "../shared/manage.ts";
import { defineAppTool } from "./definition.ts";

/** The longest `shared_get` waits for a path that isn't in the folder yet. */
export const SHARED_GET_WAIT_MAX_SECONDS = 300;
/** The most files one `shared_get` brings: a `prefix` past it names how many more there are. */
export const SHARED_GET_FILES_MAX = 100;
/**
 * How long `shared_get` waits for a file the control plane already has to reach the caller's copy,
 * counted from when it saw the file there, when `waitSeconds` leaves less.
 */
export const SHARED_GET_ARRIVES_WITHIN = Duration.seconds(30);

type Got =
  | { readonly path: string; readonly here: true; readonly sha256: string }
  | {
      readonly path: string;
      readonly here: false;
      readonly held?: string;
      readonly onControlPlane?: boolean;
    };

const named = (path: string) => `<shared>/${path}`;

/**
 * `shared_get`: brings shared-folder files into the caller's copy and answers once they are there,
 * at the version the control plane holds. A full copy of the folder (every machine's today) already
 * has every file or is about to, so it brings them by the round that carries them; `waitSeconds`
 * first waits for a path nobody has written yet.
 */
export const sharedGetTool = (
  store: Pick<ThreadStoreShape, "getThread">,
  folders:
    | (Pick<SharedFoldersShape, "arrival" | "placesOf" | "filesUnder"> &
        Partial<Pick<SharedFoldersShape, "manage" | "pin">>)
    | undefined,
  pollEvery: Duration.Input = Duration.seconds(1),
  arrivesWithin: Duration.Input = SHARED_GET_ARRIVES_WITHIN,
) => {
  const tool = "shared_get";
  const refuse = (message: string) => new AppToolError({ tool, message });
  const none = () => refuse("This thread has no shared folder.");

  const pathIn = (input: string, places: SharedPlaces) => {
    const trimmed = input.trim();
    if (!trimmed.startsWith("/") && !trimmed.startsWith("~"))
      return sharedPathOf(trimmed).pipe(Effect.mapError((refused) => refuse(refused.message)));
    const local = sharedHere(trimmed, places);
    if (local === undefined || local === places.here)
      return Effect.fail(
        refuse(
          `${trimmed} isn't a file in the shared folder: name it as \`<shared>/…\` or by its path under ${places.there ?? places.here}.`,
        ),
      );
    return sharedPathOf(relative(places.here, local).split(sep).join("/")).pipe(
      Effect.mapError((refused) => refuse(refused.message)),
    );
  };

  const bring = (
    shared: NonNullable<typeof folders>,
    thread: Thread,
    places: SharedPlaces,
    paths: ReadonlyArray<string>,
    wait: number,
  ) =>
    Effect.gen(function* () {
      const start = yield* Clock.currentTimeMillis;
      const writtenBy = start + wait * 1000;
      const arriveMs = Duration.toMillis(arrivesWithin);
      const seen = new Map<string, number>();
      const got = new Map<string, Got>();
      const pending = new Set(paths);
      for (;;) {
        let behind = false;
        const now = yield* Clock.currentTimeMillis;
        for (const path of pending) {
          const where = yield* shared.arrival(thread, path);
          if (where === undefined) return yield* none();
          if (where.held !== undefined) {
            got.set(path, { path: named(path), here: false, held: where.held });
            pending.delete(path);
          } else if (where.sha256 !== undefined && where.there !== false) {
            yield* shared.manage?.noteRead(thread, path) ?? Effect.void;
            got.set(path, { path: named(path), here: true, sha256: where.sha256 });
            pending.delete(path);
          } else if (where.sha256 !== undefined) {
            behind = true;
            if (!seen.has(path)) seen.set(path, now);
          }
        }
        const until = Math.max(
          ...[...pending].map((path) => {
            const at = seen.get(path);
            return at === undefined ? writtenBy : Math.max(writtenBy, at + arriveMs);
          }),
        );
        if (pending.size === 0 || now >= until) break;
        if (behind) yield* places.inStep.pipe(Effect.timeoutOption(until - now));
        yield* Effect.sleep(pollEvery);
      }
      for (const path of pending)
        got.set(path, { path: named(path), here: false, onControlPlane: seen.has(path) });
      return paths.map((path) => got.get(path)!);
    });

  return defineAppTool({
    descriptor: {
      name: tool,
      class: "self",
      description:
        "Bring shared `paths` or all under `prefix` here; `waitSeconds` waits for unwritten ones.",
    },
    input: Schema.Struct({
      paths: Schema.optionalKey(
        Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(SHARED_GET_FILES_MAX)),
      ),
      prefix: Schema.optionalKey(Schema.NonEmptyString),
      waitSeconds: Schema.optionalKey(
        Schema.Number.check(
          Schema.isGreaterThanOrEqualTo(0),
          Schema.isLessThanOrEqualTo(SHARED_GET_WAIT_MAX_SECONDS),
        ),
      ),
    }),
    handle: (threadId: ThreadId, input) =>
      Effect.gen(function* () {
        const thread = yield* store
          .getThread(threadId)
          .pipe(Effect.mapError(() => refuse(`unknown thread ${threadId}`)));
        if (folders === undefined) return yield* none();
        if ((input.paths === undefined) === (input.prefix === undefined))
          return yield* refuse("Name the files as `paths`, or a folder as `prefix`: one of them.");
        const places = yield* folders.placesOf(thread);
        if (places === undefined) return yield* none();
        const asked: string[] = [];
        for (const path of input.paths ?? []) {
          const inFolder = yield* pathIn(path, places);
          if (!asked.includes(inFolder)) asked.push(inFolder);
        }
        let more = 0;
        if (input.prefix !== undefined) {
          const prefix = input.prefix.trim();
          const top = ["<shared>", "<shared>/", "/"].includes(prefix)
            ? ""
            : yield* pathIn(prefix, places);
          const under = yield* folders.filesUnder(thread, top);
          if (under === undefined) return yield* none();
          asked.push(...under.slice(0, SHARED_GET_FILES_MAX));
          more = Math.max(0, under.length - SHARED_GET_FILES_MAX);
        }
        yield* folders.pin?.(thread, asked) ?? Effect.void;
        const files = yield* bring(folders, thread, places, asked, input.waitSeconds ?? 0);
        return {
          files,
          ...(more === 0
            ? {}
            : { more: `${more} more under the prefix: ask for a narrower one, or by \`paths\`` }),
        };
      }),
  });
};
