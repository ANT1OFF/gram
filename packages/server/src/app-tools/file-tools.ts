import {
  AppToolError,
  effectiveCheckout,
  isLocalHost,
  MAX_ATTACHMENT_BYTES,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeAttachmentName } from "../attachments/attachments.ts";
import { expandHome } from "../fs/folders.ts";
import { imageMediaType } from "../fs/images.ts";
import type { HostFileReads } from "../host/file-reads.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes.ts";
import { type SharedPlaces, sharedHere } from "../shared/copy-status.ts";
import type { SharedRefused } from "../shared/shared-store.ts";
import type { SharedFoldersShape } from "../shared/shared-folders.ts";
import { SHARED_UNSENT_NAMED } from "../shared/sync.ts";
import { defineAppTool } from "./definition.ts";

const MAX_FILES = 8;

const MEDIA_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  md: "text/markdown",
  csv: "text/csv",
  txt: "text/plain",
  log: "text/plain",
};

/** A sent file's media type: an image the transcript previews, a known document, else bytes. */
export const sentMediaType = (path: string): string =>
  imageMediaType(path) ??
  MEDIA_TYPES[extname(path).slice(1).toLowerCase()] ??
  "application/octet-stream";

const fail = (message: string) => new AppToolError({ tool: "send_file", message });
const unknownThread = (threadId: ThreadId) => () => fail(`unknown thread ${threadId}`);

/**
 * How `send_file` reaches the files of a thread on another machine: that machine's reads (absent
 * for one whose host is too old, or while it can't be reached, with why), and where this
 * machine keeps the threads' attachments, which the copies it shows go in.
 */
export interface SentFromMachines {
  readonly readsFor: (
    thread: Thread,
  ) => Effect.Effect<{ readonly name: string; readonly reads: HostFileReads }, AppToolError>;
  /** `<dataDir>/attachments`, a folder per thread, deleted with the thread. */
  readonly dir: string;
}

const sendFromMachine = (
  threadId: ThreadId,
  thread: Thread,
  files: ReadonlyArray<string>,
  machines: SentFromMachines,
) =>
  Effect.gen(function* () {
    const { name, reads } = yield* machines.readsFor(thread);
    const root = effectiveCheckout(thread).path;
    const fetched = yield* Effect.forEach(files, (file) =>
      reads
        .fetch(file, root, MAX_ATTACHMENT_BYTES)
        .pipe(Effect.mapError((error) => fail(`${error.message} (on ${name})`))),
    );
    const copies: Array<{ path: string; copy: string; size: number; mediaType: string }> = [];
    for (const file of fetched) {
      const named = sanitizeAttachmentName(basename(file.path));
      const copy = join(machines.dir, threadId, "sent", randomUUID().slice(0, 8), named);
      yield* Effect.tryPromise({
        try: async () => {
          await mkdir(join(copy, ".."), { recursive: true });
          await writeFile(copy, Buffer.from(file.data, "base64"));
        },
        catch: () => fail(`Couldn't keep a copy of ${file.path} from ${name}`),
      });
      copies.push({ path: file.path, copy, size: file.size, mediaType: sentMediaType(file.path) });
    }
    return copies;
  });

/**
 * `send_file`: puts files the agent made in front of the user, as `file` parts on its reply. Those
 * are the parts `attachment.read` serves back, so an image previews inline exactly as one the user
 * attached does. The file is referenced where it is, never copied, and may be outside the checkout:
 * a screenshot in a temp folder is the common case.
 */
export const sendFileTool = (
  runtimes: Pick<ThreadRuntimesShape, "emitChunk">,
  store: Pick<ThreadStoreShape, "getThread">,
  machines?: SentFromMachines,
) =>
  defineAppTool({
    descriptor: {
      name: "send_file",
      class: "self",
      description:
        "Show the user files already on disk, such as a screenshot, a diagram or a report, as cards in your reply; images preview inline. Paths are absolute or relative to the thread's folder. For a deliverable worth looking at, not for working files.",
    },
    input: Schema.Struct({
      files: Schema.Array(Schema.NonEmptyString).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(MAX_FILES),
      ),
    }),
    handle: (threadId, { files }) =>
      Effect.gen(function* () {
        const thread = yield* store
          .getThread(threadId)
          .pipe(Effect.mapError(unknownThread(threadId)));
        if (!isLocalHost(effectiveCheckout(thread))) {
          if (machines === undefined) {
            return yield* fail(
              "This thread's files are on another machine, which can't send here.",
            );
          }
          const copies = yield* sendFromMachine(threadId, thread, files, machines);
          for (const { copy, mediaType } of copies) {
            yield* runtimes
              .emitChunk(threadId, { type: "file", url: pathToFileURL(copy).href, mediaType })
              .pipe(Effect.mapError(unknownThread(threadId)));
          }
          return {
            sent: copies.map(({ path, size, mediaType }) => ({ path, size, mediaType })),
          };
        }
        const root = effectiveCheckout(thread).path;
        const sent: Array<{ path: string; size: number; mediaType: string }> = [];
        for (const file of files) {
          const path = resolve(root, expandHome(file.trim()));
          const info = yield* Effect.tryPromise({
            try: () => stat(path),
            catch: () => fail(`File not found: ${file}`),
          });
          if (!info.isFile()) return yield* fail(`Not a file: ${file}`);
          sent.push({ path, size: info.size, mediaType: sentMediaType(path) });
        }
        for (const { path, mediaType } of sent) {
          yield* runtimes
            .emitChunk(threadId, { type: "file", url: pathToFileURL(path).href, mediaType })
            .pipe(Effect.mapError(unknownThread(threadId)));
        }
        return { sent };
      }),
  });

/** The longest `shared_wait` waits. */
export const SHARED_WAIT_MAX_SECONDS = 300;
const SHARED_WAIT_DEFAULT_SECONDS = 60;
const SHARED_POLL = Duration.seconds(1);
const UNSENT_NAMED_DEFAULT = 20;

const none = (tool: string) =>
  new AppToolError({ tool, message: "This thread has no shared folder." });

const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());

/**
 * `shared_status` and `shared_wait`: the state of a thread's copy of the workspace's shared folder,
 * and a wait for one file to be there, on the control plane and in the thread's own copy.
 */
export const sharedFolderTools = (
  store: Pick<ThreadStoreShape, "getThread">,
  folders:
    | (Pick<SharedFoldersShape, "statusOf" | "arrival" | "placesOf"> &
        Partial<Pick<SharedFoldersShape, "manage">>)
    | undefined,
  pollEvery: Duration.Input = SHARED_POLL,
) => {
  const threadOf = (tool: string, threadId: ThreadId) =>
    store
      .getThread(threadId)
      .pipe(
        Effect.mapError(() => new AppToolError({ tool, message: `unknown thread ${threadId}` })),
      );

  const status = defineAppTool({
    descriptor: {
      name: "shared_status",
      class: "self",
      description: `This thread's copy of the shared folder: files, size, what has arrived, the first \`names\` (default ${UNSENT_NAMED_DEFAULT}) of this machine's files not yet sent, when it was last complete.`,
    },
    input: Schema.Struct({ names: Schema.optionalKey(Schema.Int) }),
    handle: (threadId, input) =>
      Effect.gen(function* () {
        const tool = "shared_status";
        const names = Math.max(
          0,
          Math.min(input.names ?? UNSENT_NAMED_DEFAULT, SHARED_UNSENT_NAMED),
        );
        const thread = yield* threadOf(tool, threadId);
        if (folders === undefined) return yield* none(tool);
        const places = yield* folders.placesOf(thread);
        const state = yield* folders.statusOf(thread);
        if (places === undefined || state === undefined) return yield* none(tool);
        return {
          folder: places.there ?? places.here,
          files: state.files,
          bytes: state.bytes,
          ...(state.versions === undefined
            ? {}
            : { version: `${state.version ?? 0} of ${state.versions}` }),
          ...(state.hostId === undefined
            ? { copy: "the control plane's own: nothing to wait for" }
            : {
                ...(state.checkedAt === undefined
                  ? { compared: "not yet: this machine's first round is still under way" }
                  : { comparedAt: iso(state.checkedAt) }),
                ...(state.arrived === undefined ? {} : { arrived: state.arrived }),
                ...(state.owedDown === undefined ? {} : { stillToArrive: state.owedDown }),
                ...(state.owedUp === undefined
                  ? state.checkedAt === undefined
                    ? {}
                    : {
                        notYetSent: "unknown: this machine's listing was cut off at the file limit",
                      }
                  : { notYetSent: state.owedUp }),
                ...(state.unsent.length === 0 || names === 0
                  ? {}
                  : { unsentFiles: state.unsent.slice(0, names) }),
                ...(state.inStepAt === undefined ? {} : { completeAt: iso(state.inStepAt) }),
              }),
          ...(state.atLimit.length === 0 ? {} : { atLimit: state.atLimit }),
          ...(state.refused ? { deletesRefused: true } : {}),
        };
      }),
  });

  const wait = defineAppTool({
    descriptor: {
      name: "shared_wait",
      class: "self",
      description: `Wait up to \`timeoutSeconds\` (default ${SHARED_WAIT_DEFAULT_SECONDS}, max ${SHARED_WAIT_MAX_SECONDS}) for a shared-folder file (\`<shared>/…\` or a path) to reach the control plane and this thread's copy.`,
    },
    input: Schema.Struct({
      path: Schema.NonEmptyString,
      timeoutSeconds: Schema.optionalKey(
        Schema.Number.check(
          Schema.isGreaterThanOrEqualTo(0),
          Schema.isLessThanOrEqualTo(SHARED_WAIT_MAX_SECONDS),
        ),
      ),
    }),
    handle: (threadId, input) =>
      Effect.gen(function* () {
        const tool = "shared_wait";
        const thread = yield* threadOf(tool, threadId);
        if (folders === undefined) return yield* none(tool);
        const places = yield* folders.placesOf(thread);
        if (places === undefined) return yield* none(tool);
        const named = input.path.trim();
        const local = named.startsWith("<shared>/")
          ? sharedHere(join(places.here, named.slice("<shared>/".length)), places)
          : sharedHere(named, places);
        if (local === undefined || local === places.here)
          return yield* new AppToolError({
            tool,
            message: `${named} isn't a file in the shared folder: name it as \`<shared>/…\` or by its path under ${places.there ?? places.here}.`,
          });
        const path = relative(places.here, local).split(sep).join("/");
        const seconds = input.timeoutSeconds ?? SHARED_WAIT_DEFAULT_SECONDS;
        const until = (yield* Clock.currentTimeMillis) + seconds * 1000;
        for (;;) {
          const where = yield* folders.arrival(thread, path);
          if (where === undefined) return yield* none(tool);
          if (where.held !== undefined)
            return { path: `<shared>/${path}`, arrived: false, held: where.held };
          if (where.sha256 !== undefined && where.there !== false) {
            yield* folders.manage?.noteRead(thread, path) ?? Effect.void;
            return { path: `<shared>/${path}`, arrived: true, sha256: where.sha256 };
          }
          if ((yield* Clock.currentTimeMillis) >= until)
            return {
              path: `<shared>/${path}`,
              arrived: false,
              waitedSeconds: seconds,
              ...(where.sha256 === undefined
                ? { onControlPlane: false }
                : { onControlPlane: true, inThisCopy: false }),
            };
          yield* Effect.sleep(pollEvery);
        }
      }),
  });

  return [status, wait];
};

const inFolder = (input: string, places: SharedPlaces) => {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/") && !trimmed.startsWith("~")) return trimmed;
  if (trimmed.split(/[/\\]/).includes("..")) return trimmed;
  const local = sharedHere(trimmed, places);
  if (local === undefined || local === places.here) return trimmed;
  return relative(places.here, local).split(sep).join("/");
};

const SharedPathInput = Schema.NonEmptyString.check(Schema.isMaxLength(1_100));

const afterIn = (after: string | undefined, places: SharedPlaces) =>
  after === undefined ? {} : { after: inFolder(after, places) };

/**
 * `shared_ls` and `shared_history`: the whole shared folder and a path's versions as the log has
 * them, whether or not they are on the caller's machine, for the orchestrator and workers to see
 * what is there and what to tidy. They only read: no folder is made or opened, on the control
 * plane or the caller's machine, so a path is `<shared>/…`, relative, or under the control plane's
 * own copy. `shared_restore`, for both, puts a version back, keeping what it replaces first;
 * `shared_rm` and `shared_archive`, for the orchestrator alone, take files out of every copy.
 */
export const sharedManageTools = (
  store: Pick<ThreadStoreShape, "getThread">,
  folders: Pick<SharedFoldersShape, "manage"> | undefined,
) => {
  const withFolder = <A>(
    tool: string,
    threadId: ThreadId,
    use: (thread: Thread, places: SharedPlaces) => Effect.Effect<A, SharedRefused>,
  ) =>
    Effect.gen(function* () {
      const thread = yield* store
        .getThread(threadId)
        .pipe(
          Effect.mapError(() => new AppToolError({ tool, message: `unknown thread ${threadId}` })),
        );
      if (folders === undefined) return yield* none(tool);
      const here = yield* folders.manage.rootOf(thread);
      if (here === undefined) return yield* none(tool);
      return yield* use(thread, { here, there: undefined, inStep: Effect.void }).pipe(
        Effect.mapError((refused) => new AppToolError({ tool, message: refused.message })),
      );
    });
  const audience = ["orchestrator", "worker"] as const;

  const ls = defineAppTool({
    descriptor: {
      name: "shared_ls",
      class: "read",
      description:
        "The shared folder as its log has it, here or not: size, writer, written, last read, versions. `sort` by size, age or read to find what to tidy; `archived` lists what was archived; `next` is the next page's `offset`.",
    },
    audience,
    rejectExcessProperties: true,
    input: Schema.Struct({
      prefix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_100))),
      sort: Schema.optionalKey(Schema.Literals(["size", "age", "read"])),
      writer: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
      archived: Schema.optionalKey(Schema.Boolean),
      limit: Schema.optionalKey(Schema.Int),
      offset: Schema.optionalKey(Schema.Int),
    }),
    handle: (threadId, input) =>
      withFolder("shared_ls", threadId, (thread, places) =>
        folders!.manage.ls(thread, {
          ...input,
          ...(input.prefix === undefined ? {} : { prefix: inFolder(input.prefix, places) }),
        }),
      ),
  });

  const history = defineAppTool({
    descriptor: {
      name: "shared_history",
      class: "read",
      description:
        "A shared-folder path's versions, newest first, and whether the store still keeps each to restore.",
    },
    audience,
    rejectExcessProperties: true,
    input: Schema.Struct({
      path: SharedPathInput,
      limit: Schema.optionalKey(Schema.Int),
      offset: Schema.optionalKey(Schema.Int),
    }),
    handle: (threadId, input) =>
      withFolder("shared_history", threadId, (thread, places) =>
        folders!.manage.history(thread, { ...input, path: inFolder(input.path, places) }),
      ),
  });

  const restore = defineAppTool({
    descriptor: {
      name: "shared_restore",
      class: "self",
      description:
        "Put back a shared-folder `path` at `version` (default: before its delete), or what is archived under `prefix` (`after` continues a batch); what it replaces is kept first.",
    },
    audience,
    rejectExcessProperties: true,
    input: Schema.Struct({
      path: Schema.optionalKey(SharedPathInput),
      version: Schema.optionalKey(Schema.Int),
      prefix: Schema.optionalKey(SharedPathInput),
      after: Schema.optionalKey(SharedPathInput),
    }),
    handle: (threadId, input) =>
      Effect.gen(function* () {
        if (
          (input.path === undefined) === (input.prefix === undefined) ||
          (input.prefix !== undefined && input.version !== undefined) ||
          (input.path !== undefined && input.after !== undefined)
        )
          return yield* new AppToolError({
            tool: "shared_restore",
            message:
              "Name either a `path` (with an optional `version`) or a `prefix` (with an optional `after`), not both.",
          });
        return yield* withFolder("shared_restore", threadId, (thread, places) =>
          folders!.manage.restore(
            thread,
            input.path === undefined
              ? { prefix: inFolder(input.prefix!, places), ...afterIn(input.after, places) }
              : {
                  path: inFolder(input.path, places),
                  ...(input.version === undefined ? {} : { version: input.version }),
                },
          ),
        );
      }),
  });

  const rm = defineAppTool({
    descriptor: {
      name: "shared_rm",
      class: "self",
      description:
        "Delete shared-folder `paths` or a `prefix` on every machine; restorable up to 14 days, less if the store of versions fills.",
    },
    audience: ["orchestrator"],
    rejectExcessProperties: true,
    input: Schema.Struct({
      paths: Schema.optionalKey(
        Schema.Array(SharedPathInput).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
      ),
      prefix: Schema.optionalKey(SharedPathInput),
      after: Schema.optionalKey(SharedPathInput),
    }),
    handle: (threadId, input) =>
      Effect.gen(function* () {
        if (
          (input.paths === undefined) === (input.prefix === undefined) ||
          (input.paths !== undefined && input.after !== undefined)
        )
          return yield* new AppToolError({
            tool: "shared_rm",
            message: "Name either `paths` or a `prefix` (with an optional `after`).",
          });
        return yield* withFolder("shared_rm", threadId, (thread, places) =>
          folders!.manage.remove(
            thread,
            input.paths === undefined
              ? { prefix: inFolder(input.prefix!, places), ...afterIn(input.after, places) }
              : { paths: input.paths.map((path) => inFolder(path, places)) },
          ),
        );
      }),
  });

  const archive = defineAppTool({
    descriptor: {
      name: "shared_archive",
      class: "self",
      description:
        "Take a shared-folder `prefix` off every machine; `shared_restore {prefix}` puts it back, up to 30 days, less if the store of versions fills.",
    },
    audience: ["orchestrator"],
    rejectExcessProperties: true,
    input: Schema.Struct({ prefix: SharedPathInput, after: Schema.optionalKey(SharedPathInput) }),
    handle: (threadId, input) =>
      withFolder("shared_archive", threadId, (thread, places) =>
        folders!.manage.archive(thread, {
          prefix: inFolder(input.prefix, places),
          ...afterIn(input.after, places),
        }),
      ),
  });

  return [ls, history, restore, rm, archive];
};
