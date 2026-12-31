import { HostId, ThreadId, type WorkspaceId } from "@gram/contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OutsideService } from "../embedding/config.ts";
import { callOutside, type OutsideCall } from "../embedding/outside.ts";
import { bytesOf } from "./bytes.ts";
import { isCause, type SharedVersion } from "./shared-log.ts";

const NAME = "object store";
const ANSWER_MAX_BYTES = 32 * 2 ** 20;
const BODY_WAIT_MS = 120_000;

/** The most versions, bodies and reads one change to the copy carries. */
export const SHARED_COPY_PAGE = 500;

export class SharedCopyFailed extends Data.TaggedError("SharedCopyFailed")<{
  readonly message: string;
  /**
   * `absent`: the deployment keeps no copy. `moved`: it is at another version than was thought.
   * `refused`: it won't take this, however often it is asked.
   */
  readonly why: "absent" | "moved" | "refused" | "failed";
}> {}

/** What the copy holds of a workspace's folder. */
export interface SharedCopyState {
  /** Its last version, 0 before any. */
  readonly last: number;
  readonly bodies: ReadonlyArray<string>;
}

/** What to change in the copy, whole or not at all. */
export interface SharedCopyChange {
  /** The copy's last version, as this server knows it. */
  readonly after: number;
  /** What the copy has past `after` isn't this folder's: set it aside and go on from there. */
  readonly setAside?: true;
  readonly versions?: ReadonlyArray<SharedVersion>;
  readonly kept?: ReadonlyArray<{ readonly sha256: string; readonly size: number }>;
  readonly dropped?: ReadonlyArray<string>;
  readonly reads?: ReadonlyArray<{ readonly path: string; readonly at: number }>;
}

type Copied<A> = Effect.Effect<A, SharedCopyFailed>;

/** A deployment's copy of the shared folders (docs/EMBEDDING.md, "The shared folder's copy"). */
export interface SharedCopyStore {
  readonly state: (workspaceId: WorkspaceId) => Copied<SharedCopyState>;
  /** The versions after `after`, oldest first, a page of them. */
  readonly versions: (
    workspaceId: WorkspaceId,
    after: number,
  ) => Copied<ReadonlyArray<SharedVersion>>;
  readonly reads: (
    workspaceId: WorkspaceId,
  ) => Copied<ReadonlyArray<{ readonly path: string; readonly at: number }>>;
  /** Answers the bodies of `kept` it now holds: one it is just removing has to be sent again. */
  readonly change: (
    workspaceId: WorkspaceId,
    change: SharedCopyChange,
  ) => Copied<ReadonlyArray<string>>;
  readonly putBody: (workspaceId: WorkspaceId, sha256: string, body: Blob) => Copied<void>;
  readonly getBody: (workspaceId: WorkspaceId, sha256: string) => Copied<Uint8Array | undefined>;
  /** Keeps what the machine `host` (in hex) and this server's folder last agreed on. */
  readonly putAgreement: (host: string, workspaceId: WorkspaceId, text: string) => Copied<void>;
  /** The machines, in hex, whose agreement on the workspace's folder it has. */
  readonly agreed: (workspaceId: WorkspaceId) => Copied<ReadonlyArray<string>>;
  readonly dropAgreement: (host: string, workspaceId: WorkspaceId) => Copied<void>;
  /** Each machine's agreement on the workspace's folder, by its name in hex. */
  readonly agreements: (workspaceId: WorkspaceId) => Copied<ReadonlyMap<string, string>>;
}

const State = Schema.Struct({ last: Schema.Number, bodies: Schema.Array(Schema.String) });
const Kept = Schema.Struct({ kept: Schema.Array(Schema.String) });
const Keys = Schema.Struct({ keys: Schema.Array(Schema.String) });
const Reads = Schema.Struct({
  reads: Schema.Array(Schema.Struct({ path: Schema.String, at: Schema.Number })),
});
const Versions = Schema.Struct({
  versions: Schema.Array(
    Schema.Struct({
      seq: Schema.Number,
      path: Schema.String,
      sha256: Schema.NullOr(Schema.String),
      size: Schema.Number,
      at: Schema.Number,
      hostId: Schema.NullOr(Schema.String),
      threadId: Schema.NullOr(Schema.String),
      conflict: Schema.Boolean,
      refused: Schema.Boolean,
      cause: Schema.NullOr(Schema.String),
    }),
  ),
});

const sent = (version: SharedVersion) => ({
  seq: version.seq,
  path: version.path,
  sha256: version.sha256 ?? null,
  size: version.size,
  at: version.at,
  hostId: version.hostId ?? null,
  threadId: version.threadId ?? null,
  conflict: version.conflict,
  refused: version.refused,
  cause: version.cause ?? null,
});

const received = (version: (typeof Versions.Type)["versions"][number]): SharedVersion => ({
  seq: version.seq,
  path: version.path,
  sha256: version.sha256 ?? undefined,
  size: version.size,
  at: version.at,
  hostId: version.hostId === null ? undefined : HostId.make(version.hostId),
  threadId: version.threadId === null ? undefined : ThreadId.make(version.threadId),
  conflict: version.conflict,
  refused: version.refused,
  kept: false,
  ...(isCause(version.cause) ? { cause: version.cause } : {}),
});

const bytesWithin = async (response: Response, most: number, signal: AbortSignal) => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for await (const chunk of bytesOf(response.body ?? [])) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > most) throw new Error("the answer was too long");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const unreadable = () =>
  new SharedCopyFailed({ message: `The ${NAME}'s answer can't be read`, why: "failed" });

const read = (response: Response, most: number) =>
  Effect.tryPromise({ try: (signal) => bytesWithin(response, most, signal), catch: unreadable });
const at = (workspaceId: WorkspaceId) => `/shared/${encodeURIComponent(workspaceId)}`;
const bodyAt = (workspaceId: WorkspaceId, sha256: string) =>
  `/objects/shared/${encodeURIComponent(workspaceId)}/${sha256}`;
const agreementAt = (host: string, workspaceId: WorkspaceId) =>
  `/objects/shared-sync/${host}/${encodeURIComponent(workspaceId)}.json`;

/** The copy a deployment keeps behind its object store, over HTTP. */
export const sharedCopyStoreAt = (service: OutsideService): SharedCopyStore => {
  const call = (request: OutsideCall) =>
    callOutside(NAME, service, { timeoutMs: 60_000, ...request }).pipe(
      Effect.mapError(
        ({ message, status }) =>
          new SharedCopyFailed({
            message,
            why:
              status === 404
                ? "absent"
                : status === 409
                  ? "moved"
                  : status === 400 || status === 413
                    ? "refused"
                    : "failed",
          }),
      ),
    );
  const asked = <A>(schema: Schema.Codec<A, unknown>, request: OutsideCall): Copied<A> =>
    call(request).pipe(
      Effect.flatMap((response) => read(response, ANSWER_MAX_BYTES)),
      Effect.flatMap((bytes) =>
        Effect.try({
          try: () => Schema.decodeUnknownSync(schema)(JSON.parse(bytes.toString("utf8"))),
          catch: unreadable,
        }),
      ),
    );
  const object = (path: string) =>
    call({ method: "GET", path, accept: [404], timeoutMs: BODY_WAIT_MS }).pipe(
      Effect.flatMap((response) =>
        response.status === 404
          ? Effect.promise(async () => {
              await response.body?.cancel().catch(() => undefined);
              return undefined;
            })
          : read(response, ANSWER_MAX_BYTES * 3),
      ),
    );

  const agreed = (workspaceId: WorkspaceId) =>
    asked(Keys, {
      method: "GET",
      path: `/objects?prefix=${encodeURIComponent("shared-sync/")}`,
    }).pipe(
      Effect.map(({ keys }) =>
        keys.flatMap((key) => {
          const [, host, file, ...rest] = key.split("/");
          return host !== undefined &&
            /^(?:[0-9a-f]{2})+$/.test(host) &&
            file === `${workspaceId}.json` &&
            rest.length === 0
            ? [host]
            : [];
        }),
      ),
    );

  return {
    state: (workspaceId) => asked(State, { method: "GET", path: at(workspaceId) }),
    versions: (workspaceId, after) =>
      asked(Versions, { method: "GET", path: `${at(workspaceId)}/versions?after=${after}` }).pipe(
        Effect.map(({ versions }) => versions.map(received)),
      ),
    reads: (workspaceId) =>
      asked(Reads, { method: "GET", path: `${at(workspaceId)}/reads` }).pipe(
        Effect.map(({ reads }) => reads),
      ),
    change: (workspaceId, { versions, ...change }) =>
      asked(Kept, {
        method: "POST",
        path: at(workspaceId),
        json: { ...change, ...(versions === undefined ? {} : { versions: versions.map(sent) }) },
      }).pipe(Effect.map(({ kept }) => kept)),
    putBody: (workspaceId, sha256, body) =>
      call({
        method: "PUT",
        path: bodyAt(workspaceId, sha256),
        body,
      }).pipe(Effect.asVoid),
    getBody: (workspaceId, sha256) => object(bodyAt(workspaceId, sha256)),
    putAgreement: (host, workspaceId, text) =>
      call({
        method: "PUT",
        path: agreementAt(host, workspaceId),
        bytes: Buffer.from(text, "utf8"),
      }).pipe(Effect.asVoid),
    agreed,
    dropAgreement: (host, workspaceId) =>
      call({
        method: "DELETE",
        path: `/objects?prefix=${encodeURIComponent(`shared-sync/${host}/${workspaceId}.json`)}`,
        accept: [404],
      }).pipe(Effect.asVoid),
    agreements: (workspaceId) =>
      Effect.gen(function* () {
        const found = new Map<string, string>();
        for (const host of yield* agreed(workspaceId)) {
          const text = yield* object(agreementAt(host, workspaceId));
          if (text !== undefined) found.set(host, text.toString("utf8"));
        }
        return found;
      }),
  };
};
