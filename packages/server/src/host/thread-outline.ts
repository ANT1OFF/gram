import {
  type FsFilesResult,
  isCredentialPath,
  type SlashCommand,
  type Thread,
  THREAD_OUTLINE_VERSION,
  type ThreadCommands,
  ThreadFiles,
  type ThreadFilesFolder,
  type ThreadId,
} from "@gram/contracts";
import { createHash } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  changesPrefix,
  commandsKey,
  filesKey,
  type ObjectStoreShape,
} from "../embedding/object-store.ts";
import { type EventHubShape, isThreadRemoved } from "../events/event-hub.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { makeKeeper } from "./keep-soon.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import type { StopMarks } from "./stop-marks.ts";
import { foldersOf } from "./thread-changes.ts";

/** The names one thread's record holds at most, as JSON, its own folder's first. */
export const OUTLINE_FILES_BYTES = 2 * 2 ** 20;
/** The most commands one thread's record holds, and the longest text of each. */
export const OUTLINE_COMMANDS_MAX = 500;
export const OUTLINE_COMMAND_NAME_MAX = 200;
export const OUTLINE_COMMAND_TEXT_MAX = 300;

const ALIASES_MAX = 10;
const PATH_MAX = 4096;
const NAMED_WITHIN_MS = 20_000;
const LISTED_AT_ONCE = 2;
const FOLDERS_AT_ONCE = 4;
const SLOW_WAIT_MS = 5 * 60_000;
const SLOW_WAIT_MAX_MS = 60 * 60_000;
/** How many threads' listings are remembered; one forgotten is only read from the store again. */
export const OUTLINES_REMEMBERED = 1_000;

export interface ThreadOutlinesDeps {
  readonly hosts: Pick<RemoteHostsShape, "connection"> & {
    readonly stops: Pick<StopMarks, "onChanges">;
  };
  readonly hub: Pick<EventHubShape, "internalEvents">;
  readonly runtimes: Pick<ThreadRuntimesShape, "observe">;
  readonly store: Pick<ThreadStore["Service"], "getThread">;
  readonly objects: Pick<ObjectStoreShape, "on" | "read" | "write" | "removeUnder">;
}

const shorter = (text: string) => {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length <= OUTLINE_COMMAND_TEXT_MAX
    ? line
    : `${line.slice(0, OUTLINE_COMMAND_TEXT_MAX - 1).toWellFormed()}…`;
};

const named = (name: string) => name !== "" && name.length <= OUTLINE_COMMAND_NAME_MAX;

const withinCommands = (commands: ReadonlyArray<SlashCommand>): ReadonlyArray<SlashCommand> =>
  commands
    .filter(({ name }) => named(name))
    .slice(0, OUTLINE_COMMANDS_MAX)
    .map(({ name, description, argumentHint, aliases }) => {
      const also = aliases?.filter(named).slice(0, ALIASES_MAX) ?? [];
      return {
        name,
        description: shorter(description),
        ...(argumentHint === undefined ? {} : { argumentHint: shorter(argumentHint) }),
        ...(also.length === 0 ? {} : { aliases: also }),
      };
    });

const costOf = (name: string) => Buffer.byteLength(JSON.stringify(name)) + 1;

const namesWithin = (
  files: ReadonlyArray<string>,
  left: number,
): { readonly names: ReadonlyArray<string>; readonly bytes: number; readonly cut: boolean } => {
  const names = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const fresh = [file];
    for (let slash = file.indexOf("/"); slash !== -1; slash = file.indexOf("/", slash + 1)) {
      const folder = file.slice(0, slash + 1);
      if (!names.has(folder)) fresh.push(folder);
    }
    const cost = fresh.reduce((sum, name) => sum + costOf(name), 0);
    if (bytes + cost > left) return { names: [...names].toSorted(), bytes, cut: true };
    bytes += cost;
    for (const name of fresh) names.add(name);
  }
  return { names: [...names].toSorted(), bytes, cut: false };
};

type Place = ReturnType<typeof foldersOf>[number];
type Listing = Omit<ThreadFilesFolder, "at">;
type Names = Pick<Listing, "names" | "more">;

type Marks = ReadonlyMap<
  string,
  { readonly hash: string; readonly branch: string | undefined; readonly at: number }
>;

interface Remembered {
  marks?: Marks | undefined;
  placesListed?: string;
  machineSaysSaved?: boolean;
  readonly slow: Map<string, { readonly wait: number; readonly until: number }>;
}

const filesIn = ({ entries, truncated }: FsFilesResult) => ({
  names: entries.flatMap(({ path, kind }) =>
    kind === "file" && path.length <= PATH_MAX && !isCredentialPath(path) ? [path] : [],
  ),
  ...(truncated ? { more: true as const } : {}),
});

const within = (listings: ReadonlyArray<Listing>): ReadonlyArray<Listing> => {
  let left = OUTLINE_FILES_BYTES;
  return listings.map(({ more, ...listing }) => {
    const { names, bytes, cut } = namesWithin(
      listing.names.filter((name) => !name.endsWith("/")),
      left,
    );
    left -= bytes;
    return { ...listing, names, ...(more === true || cut ? { more: true as const } : {}) };
  });
};

const hashOf = ({ path, repository, branch, more, names }: Listing) =>
  createHash("sha256")
    .update(
      JSON.stringify([path, repository, branch, more, names.filter((name) => !name.endsWith("/"))]),
    )
    .digest("base64");

const marksOf = (folders: ReadonlyArray<ThreadFilesFolder>): Marks =>
  new Map(
    folders.map((folder) => [
      folder.path,
      { hash: hashOf(folder), branch: folder.branch, at: folder.at },
    ]),
  );

const sameMarks = (one: Marks, other: Marks) => {
  const marked = (marks: Marks) =>
    JSON.stringify([...marks].map(([path, { hash }]) => [path, hash]));
  return marked(one) === marked(other);
};

const decodeFiles = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadFiles));

const placesKey = (thread: Thread) =>
  JSON.stringify(foldersOf(thread).map(({ path, hostId }) => [hostId, path]));

/**
 * Keeps what a message to a thread can name in the deployment's object store, so it can be written
 * with the thread's machine stopped: the commands its agent session reports, and the names of the
 * files in its folders on other machines. Those are read once its session has started and each time
 * a machine says it kept the thread's work, or at a turn's end where its machine never says so, only
 * over a connection the machine has open: none is started for it. Nothing is written that is there
 * already. A folder that can't be read now stays as it was recorded. One that takes too long is
 * asked for less and less often, and is recorded without names if it never was.
 */
export const startThreadOutlines = (
  deps: ThreadOutlinesDeps,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const remembered = new Map<ThreadId, Remembered>();
    const rememberedOf = (threadId: ThreadId): Remembered => {
      const held = remembered.get(threadId) ?? { slow: new Map() };
      remembered.delete(threadId);
      remembered.set(threadId, held);
      for (const oldest of remembered.keys()) {
        if (remembered.size <= OUTLINES_REMEMBERED) break;
        remembered.delete(oldest);
      }
      return held;
    };

    const threadOf = (threadId: ThreadId) =>
      deps.store.getThread(threadId).pipe(Effect.option, Effect.map(Option.getOrUndefined));

    const write = (threadId: ThreadId, key: string, record: ThreadCommands | ThreadFiles) =>
      Effect.gen(function* () {
        yield* deps.objects.write(key, JSON.stringify(record));
        if ((yield* threadOf(threadId)) === undefined)
          yield* deps.objects.removeUnder(changesPrefix(threadId));
      });

    const keepCommands = (threadId: ThreadId, reported: ReadonlyArray<SlashCommand>) =>
      Effect.gen(function* () {
        if (!(yield* deps.objects.on) || (yield* threadOf(threadId)) === undefined) return;
        const key = commandsKey(threadId);
        const kept: ThreadCommands = {
          version: THREAD_OUTLINE_VERSION,
          commands: withinCommands(reported),
        };
        const before = yield* deps.objects.read(key);
        if (before === JSON.stringify(kept)) return;
        if (before === undefined && kept.commands.length === 0) return;
        yield* write(threadId, key, kept);
      });

    const list = (
      { path, hostId }: Place,
      { slow }: Remembered,
      until: number,
    ): Effect.Effect<Names | "slow" | undefined> =>
      Effect.gen(function* () {
        const place = `${hostId}\n${path}`;
        const before = slow.get(place);
        const now = yield* Clock.currentTimeMillis;
        if (before !== undefined && now < before.until) return "slow";
        if (now >= until) return undefined;
        const answer = yield* deps.hosts.connection(hostId).pipe(
          Effect.flatMap((connection) => connection.files.names(path)),
          Effect.timeoutOption(until - now),
          Effect.catchCause(() => Effect.succeed(undefined)),
        );
        if (answer === undefined) return undefined;
        const result = Option.getOrUndefined(answer);
        if (result !== undefined && !(result.truncated && result.entries.length === 0)) {
          slow.delete(place);
          return filesIn(result);
        }
        const wait = Math.min(SLOW_WAIT_MAX_MS, (before?.wait ?? SLOW_WAIT_MS / 2) * 2);
        slow.set(place, { wait, until: (yield* Clock.currentTimeMillis) + wait });
        return "slow";
      });

    const recorded = (threadId: ThreadId) =>
      Effect.map(deps.objects.read(filesKey(threadId)), (text) =>
        text === undefined ? [] : (Option.getOrUndefined(decodeFiles(text))?.folders ?? []),
      );

    const keepFiles = (threadId: ThreadId, branches: ReadonlyMap<string, string | undefined>) =>
      Effect.gen(function* () {
        if (!(yield* deps.objects.on)) return;
        const thread = yield* threadOf(threadId);
        if (thread === undefined) return;
        const places = foldersOf(thread);
        if (places.length === 0) return;
        const held = rememberedOf(threadId);
        let before = held.marks === undefined ? yield* recorded(threadId) : undefined;
        const marks = held.marks ?? marksOf(before ?? []);
        const until = (yield* Clock.currentTimeMillis) + NAMED_WITHIN_MS;
        let all = true;
        const listings = yield* Effect.forEach(
          places,
          (place) =>
            Effect.map(list(place, held, until), (files): Listing | undefined => {
              const mark = marks.get(place.path);
              if (files === undefined || files === "slow") all = false;
              if (files === undefined || (files === "slow" && mark !== undefined)) return undefined;
              const branch = branches.get(place.path) ?? mark?.branch ?? place.branch;
              return {
                path: place.path,
                ...(place.repository === undefined ? {} : { repository: place.repository }),
                ...(branch === undefined ? {} : { branch }),
                ...(files === "slow" ? { names: [], more: true as const } : files),
              };
            }),
          { concurrency: FOLDERS_AT_ONCE },
        );
        const now = yield* Clock.currentTimeMillis;
        const next: Marks = new Map(
          places.flatMap(({ path }, at) => {
            const listing = listings[at];
            const mark = marks.get(path);
            if (listing === undefined) return mark === undefined ? [] : [[path, mark] as const];
            const hash = hashOf(listing);
            const { branch } = listing;
            return [[path, { hash, branch, at: mark?.hash === hash ? mark.at : now }] as const];
          }),
        );
        if (!sameMarks(marks, next)) {
          if (listings.includes(undefined)) before ??= yield* recorded(threadId);
          const folders = within(
            places.flatMap(
              ({ path }, at) => listings[at] ?? before?.find((each) => each.path === path) ?? [],
            ),
          ).map((listing): ThreadFilesFolder => ({
            ...listing,
            at: next.get(listing.path)?.at ?? now,
          }));
          held.marks = undefined;
          yield* write(threadId, filesKey(threadId), { version: 1, folders });
        }
        held.marks = next;
        if (all) held.placesListed = placesKey(thread);
      });

    const commandsSoon = yield* makeKeeper({
      what: "a thread's commands",
      keep: keepCommands,
      onceMoreAtClose: true,
    });
    const filesSoon = yield* makeKeeper({
      what: "the names of a thread's files",
      keep: keepFiles,
      atOnce: LISTED_AT_ONCE,
      onceMoreAtClose: false,
    });

    const off = deps.hosts.stops.onChanges(({ threadId, folders }) => {
      rememberedOf(threadId).machineSaysSaved = true;
      filesSoon(threadId, (waiting) => {
        const branches = new Map(waiting);
        for (const { cwd, branch } of folders) branches.set(cwd, branch);
        return branches;
      });
    });
    yield* Effect.addFinalizer(() => Effect.sync(off));
    yield* deps.runtimes.observe({
      onTurnEnd: (thread) =>
        Effect.sync(() => {
          if (foldersOf(thread).length > 0 && rememberedOf(thread.id).machineSaysSaved !== true)
            filesSoon(thread.id, (waiting) => new Map(waiting));
        }),
    });
    yield* deps.hub
      .internalEvents(
        (event) => event.type === "thread.identity" || isThreadRemoved(event),
        "thread outlines",
      )
      .pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type === "thread.removed") remembered.delete(event.threadId);
            if (event.type !== "thread.identity") return;
            commandsSoon(event.threadId, () => event.identity.commands);
            const thread = yield* threadOf(event.threadId);
            if (
              thread !== undefined &&
              remembered.get(event.threadId)?.placesListed !== placesKey(thread)
            )
              filesSoon(event.threadId, (waiting) => new Map(waiting));
          }),
        ),
        Effect.forkScoped,
      );
  });
