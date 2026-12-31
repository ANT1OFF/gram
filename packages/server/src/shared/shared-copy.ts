import type { WorkspaceId } from "@gram/contracts";
import { isSharedWorkspaceId } from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { openAsBlob } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { Embedding } from "../embedding/embedding.ts";
import { ServerRecords } from "../persistence/server-records.ts";
import { agreementOf, goesOnAfter, isCopied, lastInBoth } from "./copy-history.ts";
import {
  SHARED_COPY_PAGE,
  SharedCopyFailed,
  type SharedCopyStore,
  sharedCopyStoreAt,
} from "./copy-store.ts";
import { SHARED_DIR, SHARED_SYNC_DIR, SharedFolders } from "./shared-folders.ts";
import type { SharedLog } from "./shared-log.ts";
import { SharedOrigin, type SharedOriginShape } from "./shared-origin.ts";
import { SHARED_STORE_DIR } from "./store-bodies.ts";
import { SHARED_MIRROR_MARKER } from "./tree.ts";

const COPY_EVERY = "5 seconds";
const SETTLED_WITHIN = "5 seconds";
const LAST_PASS_WITHIN = "20 seconds";
const AFTER_A_FAILURE_MS = 60_000;
const HOUR_MS = 60 * 60_000;
const ASK_AGAIN_AFTER_MS = 24 * HOUR_MS;
const AGREEMENTS_EVERY_MS = 5 * 60_000;
const TOLD_TOGETHER = 100;
const BODIES_WITHIN_MS = 60_000;
const LAST_BODIES_WITHIN_MS = 8_000;
const LAST_BODY_WITHIN = "5 seconds";

interface Over {
  readonly final: boolean;
  bodiesMayFail: number;
  bodiesUntil: number;
}

interface Known {
  last: number;
  readonly bodies: Set<string>;
  readonly askedAt: number;
  readsTo: number;
  readsAt: number;
  agreementsAt: number;
  sent: string | undefined;
}

const whyOf = (cause: Cause.Cause<unknown>) =>
  cause.reasons.flatMap((reason) =>
    reason._tag === "Fail" && reason.error instanceof SharedCopyFailed ? [reason.error.why] : [],
  )[0];

const pages = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(items.length / SHARED_COPY_PAGE) }, (_, page) =>
    items.slice(page * SHARED_COPY_PAGE, (page + 1) * SHARED_COPY_PAGE),
  );

/**
 * Sends the shared folders under `dataDir` to a deployment's copy: a pass sends the bodies the copy
 * lacks and then the versions that name them, a page at a time, and last what each machine agreed
 * on, only while the log has every file it names. A body that doesn't arrive is sent again later and
 * holds back no version. Nothing here changes the folder, its store or its log, and a pass that
 * fails is made up for by the next. `startLog` starts the log of a folder that has none, as an older
 * release left it.
 */
export const makeSharedCopy = (
  dataDir: string,
  log: SharedLog,
  copy: SharedCopyStore,
  {
    startLog,
    ready = () => Effect.void,
  }: {
    readonly startLog: (workspaceId: WorkspaceId) => Effect.Effect<unknown>;
    readonly ready?: SharedOriginShape["ready"];
  },
) => {
  const knowns = new Map<WorkspaceId, Known>();
  const agreementsSent = new Map<string, string>();
  const refused = new Set<string>();
  const putOffs = new Map<string, { readonly until: number; readonly wait: number }>();
  const putOff = (id: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const wait = Math.min(HOUR_MS, (putOffs.get(id)?.wait ?? AFTER_A_FAILURE_MS / 2) * 2);
        putOffs.set(id, { until: now + wait, wait });
      }),
    );
  const notBefore = new Map<WorkspaceId, number>();
  let absentUntil = 0;

  const ask = (workspaceId: WorkspaceId, now: number) =>
    Effect.gen(function* () {
      const state = yield* copy.state(workspaceId);
      const last = yield* lastInBoth(log, copy, workspaceId, state.last);
      if (last === 0 && state.last > 0) {
        notBefore.set(workspaceId, now + HOUR_MS);
        return yield* new SharedCopyFailed({
          message: "The copy is of another folder: they have no version in common",
          why: "failed",
        });
      }
      if (last < state.last) {
        if (!(yield* goesOnAfter(log, workspaceId, last)))
          return yield* new SharedCopyFailed({
            message: "The copy goes on from this disk, which has yet to be brought up to it",
            why: "failed",
          });
        for (const host of yield* copy.agreed(workspaceId))
          yield* copy.dropAgreement(host, workspaceId);
        yield* copy.change(workspaceId, { after: last, setAside: true });
        yield* Effect.logWarning(
          "shared folder: this disk went another way than its copy, so the copy's later versions were set aside",
        ).pipe(Effect.annotateLogs({ workspaceId, from: last, had: state.last }));
      }
      return {
        last,
        bodies: new Set(state.bodies),
        askedAt: now,
        readsTo: 0,
        readsAt: 0,
        agreementsAt: 0,
        sent: undefined,
      } satisfies Known;
    });

  const putBody = (workspaceId: WorkspaceId, known: Known, sha256: string, over: Over) =>
    Effect.gen(function* () {
      const id = `${workspaceId}/${sha256}`;
      if (known.bodies.has(sha256) || refused.has(id)) return "left" as const;
      const now = yield* Clock.currentTimeMillis;
      if (over.bodiesMayFail === 0 || now >= over.bodiesUntil) return "later" as const;
      if (!over.final && now < (putOffs.get(id)?.until ?? 0)) return "later" as const;
      const file = join(dataDir, SHARED_STORE_DIR, workspaceId, "objects", sha256);
      const info = yield* Effect.promise(() => lstat(file).catch(() => undefined));
      if (info?.isFile() !== true) return "left" as const;
      const body = yield* Effect.promise(() => openAsBlob(file).catch(() => undefined));
      if (body === undefined) return "left" as const;
      const sending = copy.putBody(workspaceId, sha256, body);
      return yield* (over.final ? sending.pipe(Effect.timeout(LAST_BODY_WITHIN)) : sending).pipe(
        Effect.as({ sha256, size: info.size }),
        Effect.catch((error) =>
          Effect.gen(function* () {
            const never = error instanceof SharedCopyFailed && error.why === "refused";
            if (never) refused.add(id);
            else {
              over.bodiesMayFail -= 1;
              yield* putOff(id);
            }
            yield* Effect.logWarning(
              "shared folder: a file's contents didn't reach the object store",
            ).pipe(Effect.annotateLogs({ workspaceId, sha256, again: !never, why: error.message }));
            return never ? ("left" as const) : ("later" as const);
          }),
        ),
      );
    });

  const putBodies = (
    workspaceId: WorkspaceId,
    known: Known,
    sha256s: Iterable<string>,
    over: Over,
  ) =>
    Effect.gen(function* () {
      const put: Array<{ readonly sha256: string; readonly size: number }> = [];
      let whole = true;
      for (const sha256 of new Set(sha256s)) {
        const done = yield* putBody(workspaceId, known, sha256, over);
        if (done === "later") whole = false;
        else if (done !== "left") put.push(done);
      }
      if (put.length === 0) return { sent: 0, whole };
      const kept = new Set(yield* copy.change(workspaceId, { after: known.last, kept: put }));
      for (const { sha256 } of put) {
        const id = `${workspaceId}/${sha256}`;
        if (kept.has(sha256)) {
          known.bodies.add(sha256);
          putOffs.delete(id);
        } else yield* putOff(id);
      }
      return { sent: kept.size, whole: whole && kept.size === put.length };
    });

  const sendVersions = (workspaceId: WorkspaceId, known: Known, upTo: number, over: Over) =>
    Effect.gen(function* () {
      let versions = 0;
      let bodies = 0;
      let whole = true;
      for (let from = known.last; from < upTo;) {
        const page = (yield* log.after(workspaceId, from, TOLD_TOGETHER)).filter(
          ({ seq }) => seq <= upTo,
        );
        if (page.length === 0) break;
        from = page.at(-1)!.seq;
        const copied = page.filter(isCopied);
        if (copied.length === 0) continue;
        const put = yield* putBodies(
          workspaceId,
          known,
          copied.flatMap(({ kept, sha256 }) => (kept && sha256 !== undefined ? [sha256] : [])),
          over,
        );
        yield* copy.change(workspaceId, { after: known.last, versions: copied });
        known.last = copied.at(-1)!.seq;
        versions += copied.length;
        bodies += put.sent;
        whole &&= put.whole;
      }
      return { versions, bodies, whole };
    });

  const sendRest = (workspaceId: WorkspaceId, known: Known, over: Over) =>
    Effect.gen(function* () {
      const left = (yield* log.keptBodies(workspaceId)).flatMap(({ sha256 }) =>
        known.bodies.has(sha256) ? [] : [sha256],
      );
      let sent = 0;
      let whole = true;
      for (let from = 0; from < left.length; from += TOLD_TOGETHER) {
        const put = yield* putBodies(
          workspaceId,
          known,
          left.slice(from, from + TOLD_TOGETHER),
          over,
        );
        sent += put.sent;
        whole &&= put.whole;
      }
      return { sent, whole };
    });

  const sendDropped = (workspaceId: WorkspaceId, known: Known) =>
    Effect.gen(function* () {
      const claimed = new Set(yield* log.claimed(workspaceId));
      const dropped = [...known.bodies].filter((sha256) => !claimed.has(sha256));
      for (const page of pages(dropped)) {
        yield* copy.change(workspaceId, { after: known.last, dropped: page });
        for (const sha256 of page) known.bodies.delete(sha256);
      }
    });

  const sendReads = (workspaceId: WorkspaceId, known: Known, now: number) =>
    Effect.gen(function* () {
      const reads = [...(yield* log.reads(workspaceId))].flatMap(([path, at]) =>
        at > known.readsTo ? [{ path, at }] : [],
      );
      for (const page of pages(reads))
        yield* copy.change(workspaceId, { after: known.last, reads: page });
      known.readsTo = reads.reduce((most, { at }) => Math.max(most, at), known.readsTo);
      known.readsAt = now;
    });

  const sendAgreements = (workspaceId: WorkspaceId, known: Known, now: number) =>
    Effect.gen(function* () {
      const records = join(dataDir, SHARED_SYNC_DIR);
      const hosts = yield* Effect.promise(() => readdir(records).catch(() => []));
      const name = yield* Effect.promise(() =>
        readFile(join(dataDir, SHARED_DIR, workspaceId, SHARED_MIRROR_MARKER), "utf8").catch(
          () => undefined,
        ),
      );
      known.agreementsAt = now;
      if (name === undefined) return;
      const current = new Map<string, string>();
      for (const host of hosts) {
        if (!/^(?:[0-9a-f]{2})+$/.test(host)) continue;
        const text = yield* Effect.promise(() =>
          readFile(join(records, host, `${workspaceId}.json`), "utf8").catch(() => undefined),
        );
        if (text !== undefined && agreementOf(text)?.server === name.trim())
          current.set(host, text);
      }
      for (const host of yield* copy.agreed(workspaceId)) {
        if (current.has(host)) continue;
        yield* copy.dropAgreement(host, workspaceId);
        agreementsSent.delete(`${host}/${workspaceId}`);
      }
      const changed = [...current].filter(
        ([host, text]) => agreementsSent.get(`${host}/${workspaceId}`) !== text,
      );
      if (changed.length === 0) return;
      const had = new Set<string>();
      const deleted = new Set<string>();
      for (let seq = 0; seq < known.last;) {
        const versions = yield* log.after(workspaceId, seq, SHARED_COPY_PAGE);
        if (versions.length === 0) break;
        for (const each of versions.filter((version) => version.seq <= known.last)) {
          had.add(`${each.sha256}/${each.path}`);
          if (each.sha256 === undefined) deleted.add(each.path);
          else deleted.delete(each.path);
        }
        seq = versions.at(-1)!.seq;
      }
      for (const [host, text] of changed) {
        const files = agreementOf(text)?.files ?? [];
        if (files.some(([path, sha256]) => deleted.has(path) || !had.has(`${sha256}/${path}`)))
          continue;
        yield* copy.putAgreement(host, workspaceId, text);
        agreementsSent.set(`${host}/${workspaceId}`, text);
      }
    });

  const send = (workspaceId: WorkspaceId, over: Over) =>
    Effect.gen(function* () {
      const { final } = over;
      const now = yield* Clock.currentTimeMillis;
      if (!final) over.bodiesUntil = now + BODIES_WITHIN_MS;
      yield* ready(workspaceId);
      let known = knowns.get(workspaceId);
      if (known === undefined || now - known.askedAt >= ASK_AGAIN_AFTER_MS) {
        knowns.delete(workspaceId);
        known = yield* ask(workspaceId, now);
        knowns.set(workspaceId, known);
      }
      const mark = yield* log.mark(workspaceId);
      let bodies = 0;
      let versions = 0;
      if (known.sent !== mark) {
        const upTo = yield* log.last(workspaceId);
        const fresh = yield* sendVersions(workspaceId, known, upTo, over);
        const rest = yield* sendRest(workspaceId, known, over);
        bodies = fresh.bodies + rest.sent;
        versions = fresh.versions;
        yield* sendDropped(workspaceId, known);
        if (fresh.whole && rest.whole) known.sent = mark;
      }
      if (final || now - known.readsAt >= HOUR_MS) yield* sendReads(workspaceId, known, now);
      if (final || now - known.agreementsAt >= AGREEMENTS_EVERY_MS)
        yield* sendAgreements(workspaceId, known, now);
      if (bodies + versions > 0)
        yield* Effect.logInfo("shared folder: copied to the object store").pipe(
          Effect.annotateLogs({ workspaceId, bodies, versions, last: known.last }),
        );
    });

  const startLogs = Effect.gen(function* () {
    for (const workspaceId of yield* log.unlogged) {
      if (!isSharedWorkspaceId(workspaceId)) continue;
      const names = yield* Effect.promise(() =>
        readdir(join(dataDir, SHARED_DIR, workspaceId)).catch(() => []),
      );
      if (names.some((name) => !name.startsWith("."))) yield* startLog(workspaceId);
    }
  });

  const passOver = (final: boolean) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (now < absentUntil) return;
      const over: Over = {
        final,
        bodiesMayFail: final ? 2 : 1,
        bodiesUntil: now + LAST_BODIES_WITHIN_MS,
      };
      yield* startLogs;
      for (const workspaceId of yield* log.workspaces) {
        if (!isSharedWorkspaceId(workspaceId)) continue;
        if (!final && now < (notBefore.get(workspaceId) ?? 0)) continue;
        yield* send(workspaceId, over).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) notBefore.delete(workspaceId);
              else knowns.delete(workspaceId);
            }),
          ),
          Effect.retry({
            times: 1,
            while: (error) => error instanceof SharedCopyFailed && error.why === "moved",
          }),
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const why = whyOf(cause);
              if (why === "absent") absentUntil = now + HOUR_MS;
              if (now >= (notBefore.get(workspaceId) ?? 0))
                notBefore.set(workspaceId, now + AFTER_A_FAILURE_MS);
              yield* Effect.logWarning("shared folder: couldn't copy it to the object store").pipe(
                Effect.annotateLogs({
                  workspaceId,
                  why: why ?? "failed",
                  cause: Cause.pretty(cause),
                }),
              );
            }),
          ),
        );
        if (absentUntil > now) return;
      }
    });

  return {
    /** One pass over every workspace; one that failed waits a minute and holds back no other. */
    pass: passOver(false),
    /** A pass that leaves nothing for a later one: before the server stops. */
    lastPass: passOver(true),
  };
};

/** Keeps the deployment's copy of the shared folders, where it has an object store. */
export const SharedCopyLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const { config, on } = yield* Embedding;
    if (config.objectStore === undefined) return;
    const { dataDir } = yield* ServerConfig;
    const folders = yield* SharedFolders;
    const copy = makeSharedCopy(
      dataDir,
      (yield* ServerRecords).sharedLog,
      sharedCopyStoreAt(config.objectStore),
      { startLog: folders.folderOf, ready: (yield* SharedOrigin).ready },
    );
    const passing = yield* Semaphore.make(1);
    const whileOn = (pass: Effect.Effect<void, unknown>) =>
      passing.withPermits(1)(
        on.pipe(
          Effect.flatMap((now) => (now ? pass : Effect.void)),
          Effect.catchCause((cause) =>
            Effect.logWarning("shared folder: a pass over the copies failed").pipe(
              Effect.annotateLogs({ cause: String(cause) }),
            ),
          ),
        ),
      );
    yield* Effect.addFinalizer(() =>
      folders.settle.pipe(
        Effect.timeoutOption(SETTLED_WITHIN),
        Effect.andThen(whileOn(copy.lastPass).pipe(Effect.timeoutOption(LAST_PASS_WITHIN))),
        Effect.tap((done) =>
          done._tag === "None"
            ? Effect.logError("shared folder: the server stops before all of it was copied")
            : Effect.void,
        ),
        Effect.interruptible,
      ),
    );
    yield* Effect.sleep(COPY_EVERY).pipe(
      Effect.andThen(whileOn(copy.pass)),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
