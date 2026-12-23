import { embeddingOn, fieldsOf } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import {
  OrchestrationMemory,
  type OrchestrationMemoryShape,
  VERSION,
} from "../orchestration/memory.ts";
import { carriedFromDisk } from "../orchestration/memory-carry.ts";
import {
  memoryInStore,
  type MemoryStore,
  MemoryStoreFailed,
  type StoredFile,
  type StoredMemory,
} from "../orchestration/memory-stored.ts";
import { adoptedNote } from "../orchestration/memory-versions.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { bytesOf } from "../shared/bytes.ts";
import type { OutsideService } from "./config.ts";
import { callOutside, type OutsideCall } from "./outside.ts";

const NAME = "memory store";
const TIMEOUT_MS = 10_000;
const CARRY_TIMEOUT_MS = 60_000;
const ANSWER_MAX_BYTES = 32 * 2 ** 20;
const REVISION = /^[A-Za-z0-9_-]{1,64}$/;

const unreadAnswerToChange = new MemoryStoreFailed({
  message: `The ${NAME} gave an answer that can't be read.`,
  refused: false,
});

const answerless = new MemoryStoreFailed({
  message: `The ${NAME} gave an answer that can't be read.`,
  refused: true,
});

const readJson = async (response: Response): Promise<unknown> => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for await (const chunk of bytesOf(response.body ?? [])) {
    size += chunk.byteLength;
    if (size > ANSWER_MAX_BYTES) throw new Error("the answer was too long");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
};

const listOf = <A>(value: unknown, read: (item: unknown) => A | undefined) => {
  if (!Array.isArray(value)) return undefined;
  const out: Array<A> = [];
  for (const item of value as ReadonlyArray<unknown>) {
    const one = read(item);
    if (one === undefined) return undefined;
    out.push(one);
  }
  return out;
};

const storedFile = (value: unknown): StoredFile | undefined => {
  const fields = fieldsOf(value);
  const [path, content, modifiedAt] = ["path", "content", "modifiedAt"].map((key) =>
    fields.get(key),
  );
  return typeof path === "string" && typeof content === "string" && typeof modifiedAt === "number"
    ? { path, content, modifiedAt }
    : undefined;
};

const storedVersion = (value: unknown): StoredMemory["versions"][number] | undefined => {
  const fields = fieldsOf(value);
  const version = fields.get("version");
  const files = fields.get("files");
  const { adoptedAt, ...note } = adoptedNote(JSON.stringify(value) ?? "");
  return typeof version === "string" &&
    VERSION.test(version) &&
    typeof files === "number" &&
    adoptedAt !== undefined
    ? { version, files, adoptedAt, ...note }
    : undefined;
};

const storedMemory = (value: unknown): StoredMemory | undefined => {
  const fields = fieldsOf(value);
  const revision = fields.get("revision");
  const version = fields.get("version");
  const files = listOf(fields.get("files"), storedFile);
  const versions = listOf(fields.get("versions"), storedVersion);
  return typeof revision === "string" &&
    REVISION.test(revision) &&
    typeof version === "string" &&
    files !== undefined &&
    versions?.some((kept) => kept.version === version) === true
    ? { revision, version, files, versions }
    : undefined;
};

const json = (response: Response) =>
  Effect.tryPromise({
    try: () => readJson(response),
    catch: () =>
      new MemoryStoreFailed({ message: `The ${NAME}'s answer broke off.`, refused: false }),
  });
const drop = (response: Response) =>
  Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());
const at = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`;

/** Memory in the deployment's store, over HTTP (docs/EMBEDDING.md, "A memory store"). */
export const memoryStoreAt = (service: OutsideService): MemoryStore => {
  const ask = (call: OutsideCall) =>
    callOutside(NAME, service, { timeoutMs: TIMEOUT_MS, ...call }).pipe(
      Effect.mapError(
        ({ message, status }) =>
          new MemoryStoreFailed({
            message: `${message}.`,
            refused: status !== undefined && status < 500 && status !== 408 && status !== 429,
          }),
      ),
    );

  return {
    load: (workspaceId, known) =>
      Effect.gen(function* () {
        const query = known === undefined ? "" : `?known=${encodeURIComponent(known)}`;
        const answer = yield* json(
          yield* ask({ method: "GET", path: `${at(workspaceId)}${query}` }),
        );
        if (!Predicate.isObject(answer)) return yield* answerless;
        const fields = fieldsOf(answer);
        if (known !== undefined && fields.get("unchanged") === true) return "unchanged" as const;
        if (fields.get("memory") === null) return undefined;
        return storedMemory(fields.get("memory")) ?? (yield* answerless);
      }),

    version: (workspaceId, version) =>
      Effect.gen(function* () {
        const response = yield* ask({
          method: "GET",
          path: `${at(workspaceId)}/versions/${version}`,
          accept: [404],
        });
        if (response.status === 404) return yield* Effect.as(drop(response), undefined);
        const files = listOf(fieldsOf(yield* json(response)).get("files"), storedFile);
        return files ?? (yield* answerless);
      }),

    carry: (workspaceId, version) =>
      Effect.gen(function* () {
        const response = yield* ask({
          method: "PUT",
          path: `${at(workspaceId)}/versions/${version.version}`,
          json: version,
          accept: [409],
          timeoutMs: CARRY_TIMEOUT_MS,
        });
        yield* drop(response);
        return response.status === 409 ? ("conflict" as const) : ("done" as const);
      }),

    change: (workspaceId, change) =>
      Effect.gen(function* () {
        const response = yield* ask({
          method: "POST",
          path: `${at(workspaceId)}/changes`,
          json: change,
          accept: [409],
        });
        if (response.status === 409) return yield* Effect.as(drop(response), "conflict" as const);
        const memory = storedMemory(fieldsOf(yield* json(response)).get("memory"));
        return memory ?? (yield* unreadAnswerToChange);
      }),
  };
};

interface MemoryMove {
  readonly workspaces: ReadonlyArray<string>;
  readonly unmoved: ReadonlyArray<string>;
}

const tellMove = (service: OutsideService, move: MemoryMove) =>
  callOutside(NAME, service, {
    method: "PUT",
    path: "/workspaces",
    json: move,
    accept: [404, 405],
    timeoutMs: TIMEOUT_MS,
  }).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? Effect.map(
            json(response),
            (answer) => Predicate.isObject(answer) && fieldsOf(answer).get("takesRemoved") === true,
          )
        : Effect.as(drop(response), false),
    ),
  );

const WORKSPACE_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const workspacesWithAFolder = (root: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.tryPromise(() => readdir(root, { withFileTypes: true })).pipe(
    Effect.map((entries) =>
      entries
        .filter((entry) => entry.isDirectory() && WORKSPACE_FOLDER.test(entry.name))
        .map((entry) => entry.name),
    ),
    Effect.orElseSucceed(() => []),
  );

const removedWithMemory = (
  root: string,
  had: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>> => {
  const onDisk = carriedFromDisk(root);
  return Effect.flatMap(workspacesWithAFolder(root), (folders) =>
    Effect.filter(
      folders.filter((id) => !had.includes(id)),
      (id) =>
        onDisk(id).pipe(
          Effect.map((memory) => memory !== undefined),
          Effect.orElseSucceed(() => true),
        ),
    ),
  );
};

const thereWhileOn = (
  on: Effect.Effect<boolean>,
  there: OrchestrationMemoryShape,
  here: OrchestrationMemoryShape,
): OrchestrationMemoryShape => {
  const pick = <A, E>(
    use: (memory: OrchestrationMemoryShape) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E> => Effect.flatMap(on, (yes) => use(yes ? there : here));
  return {
    init: (id) => pick((memory) => memory.init(id)),
    list: (id) => pick((memory) => memory.list(id)),
    read: (id, path) => pick((memory) => memory.read(id, path)),
    listForWorker: (id) => pick((memory) => memory.listForWorker(id)),
    readForWorker: (id, path) => pick((memory) => memory.readForWorker(id, path)),
    workerProblem: (id, path) => pick((memory) => memory.workerProblem(id, path)),
    index: (id) => pick((memory) => memory.index(id)),
    write: (id, path, content) => pick((memory) => memory.write(id, path, content)),
    modify: (id, path, change, options) =>
      pick((memory) => memory.modify(id, path, change, options)),
    remove: (id, path, options) => pick((memory) => memory.remove(id, path, options)),
    currentVersion: (id) => pick((memory) => memory.currentVersion(id)),
    root: (id) => pick((memory) => memory.root(id)),
    versions: (id) => pick((memory) => memory.versions(id)),
    readVersion: (id, version, path) => pick((memory) => memory.readVersion(id, version, path)),
    snapshot: (id) => pick((memory) => memory.snapshot(id)),
    adopt: (id, files, options) => pick((memory) => memory.adopt(id, files, options)),
    restore: (id, version) => pick((memory) => memory.restore(id, version)),
  };
};

const memoryRoot = (config: Pick<ServerConfigShape, "dataDir">): string =>
  join(config.dataDir, "orchestration");

/**
 * The orchestrators' memory: files in the data folder, or the deployment's store where
 * `GRAM_MEMORY_STORE_URL` names one and hosted features are on.
 */
export const memoryHere = (
  config: Pick<ServerConfigShape, "dataDir" | "embed">,
  store: Pick<ThreadStoreShape, "getSettings">,
): Effect.Effect<OrchestrationMemoryShape> =>
  Effect.gen(function* () {
    const root = memoryRoot(config);
    const here = yield* OrchestrationMemory.pipe(Effect.provide(OrchestrationMemory.layerAt(root)));
    const outside = config.embed?.memoryStore;
    if (outside === undefined) return here;
    return thereWhileOn(
      Effect.map(store.getSettings, embeddingOn),
      memoryInStore(memoryStoreAt(outside), carriedFromDisk(root)),
      here,
    );
  });

const CARRY_RETRY = Duration.minutes(1);
const ASK_AGAIN = Duration.seconds(10);

/**
 * Moves the memory on this disk to the store, trying again each round until all of it has moved,
 * and tells the store what the server has and what hasn't moved, each time that changes. A removed
 * workspace's memory (removing one leaves its folder) moves only once the store knows the workspace
 * was removed and has said it takes such memory.
 */
export const carryAll = (
  service: OutsideService,
  root: string,
  store: Pick<ThreadStoreShape, "getSettings" | "listWorkspaces">,
  memory: Pick<OrchestrationMemoryShape, "versions">,
  every: Duration.Input = CARRY_RETRY,
): Effect.Effect<never> =>
  Effect.gen(function* () {
    while (!embeddingOn(yield* store.getSettings)) yield* Effect.sleep(ASK_AGAIN);
    const here = Effect.map(store.listWorkspaces, (states) =>
      states.map(({ workspace }): string => workspace.id),
    );
    const had = yield* here;
    const waiting = new Set([...had, ...(yield* removedWithMemory(root, had))]);
    let told: string | undefined;
    let takesRemoved = false;

    const tell = Effect.gen(function* () {
      const listed = yield* here;
      const move: MemoryMove = { workspaces: listed, unmoved: [...waiting] };
      const saying = JSON.stringify(move);
      if (saying === told) return listed;
      const said = yield* Effect.result(tellMove(service, move));
      takesRemoved = said._tag === "Success" && said.success;
      if (said._tag === "Success") told = saying;
      else
        yield* Effect.logWarning("the memory store wasn't told what moved").pipe(
          Effect.annotateLogs({ error: said.failure.message }),
        );
      return listed;
    });
    const carry = (ids: ReadonlyArray<string>) =>
      Effect.forEach(
        ids,
        (workspaceId) =>
          Effect.gen(function* () {
            const asked = yield* Effect.result(memory.versions(workspaceId));
            if (asked._tag === "Success") waiting.delete(workspaceId);
            else
              yield* Effect.logWarning("memory not moved to its store yet").pipe(
                Effect.annotateLogs({ workspaceId, error: asked.failure.message }),
              );
          }),
        { discard: true },
      );

    while (true) {
      const listed = yield* here;
      yield* carry([...waiting].filter((id) => listed.includes(id)));
      const said = yield* tell;
      if (takesRemoved) {
        yield* carry([...waiting].filter((id) => !said.includes(id)));
        yield* tell;
      }
      yield* Effect.sleep(every);
    }
  });

/**
 * `memoryHere` for the server. With a store, the memory on this disk is moved there as the server
 * starts, so it is in the store before anyone looks for it there.
 */
export const OrchestrationMemoryLive: Layer.Layer<
  OrchestrationMemory,
  never,
  ServerConfig | ThreadStore
> = Layer.effect(
  OrchestrationMemory,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const store = yield* ThreadStore;
    const memory = yield* memoryHere(config, store);
    const outside = config.embed?.memoryStore;
    if (outside !== undefined)
      yield* Effect.forkScoped(carryAll(outside, memoryRoot(config), store, memory));
    return memory;
  }),
);
