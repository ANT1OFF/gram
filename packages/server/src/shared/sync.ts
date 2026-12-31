import {
  isSharedHeldName,
  SHARED_ABSENT,
  SHARED_PART_BYTES,
  type SharedEntry,
  type SharedListing,
  type SharedPart,
  SHARED_FOLDER_MAX_BYTES,
  type SharedStandInPlace,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { SharedToolDelete } from "./shared-log.ts";
import { lazyBodies, SHARED_LAZY_SMALL_BYTES, type SharedLazy, smallBodies } from "./lazy.ts";
import { standingFor } from "./stand-in.ts";
import type { SharedWrite } from "./tree.ts";

/** What agents' tools deleted on purpose, by path; `"unknown"` when it couldn't be read. */
export type SharedIntended = ReadonlyMap<string, SharedToolDelete> | "unknown";

const oldCopyOf = (tool: SharedToolDelete, held: string, agreed: string | undefined): boolean =>
  held === tool.removed || (held === agreed && tool.earlier.includes(held));

/** One side of a sync, the calls `SharedTree` makes, failing with anything. */
export interface SharedSide {
  readonly list: Effect.Effect<SharedListing, unknown>;
  readonly read: (
    path: string,
    offset: number,
    length: number,
  ) => Effect.Effect<SharedPart, unknown>;
  readonly write: (write: SharedWrite) => Effect.Effect<{ readonly placed: boolean }, unknown>;
  readonly remove: (
    path: string,
    ifMatch: string,
  ) => Effect.Effect<{ readonly removed: boolean }, unknown>;
  /** A lazy machine's (`HostShared.placeStandIns`): absent on a full copy. */
  readonly placeStandIns?: (
    standIns: ReadonlyArray<SharedStandInPlace>,
  ) => Effect.Effect<ReadonlyArray<boolean>, unknown>;
}

/**
 * What the two sides last agreed on: each file's hash, and the copies of the folder they agreed it
 * with, by each listing's `mirror`. Agreed with another copy, it says nothing about this one.
 */
export interface SharedBase {
  readonly files: Readonly<Record<string, string>>;
  readonly server?: string | undefined;
  readonly host?: string | undefined;
  /**
   * The paths the machine held as stand-ins when the round ended; absent from a base written
   * before rounds kept it, which says nothing about which paths were stand-ins.
   */
  readonly remote?: ReadonlyArray<string> | undefined;
}

/** Two sides that have never agreed on anything: a first copy, which deletes nothing. */
export const NO_BASE: SharedBase = { files: {} };

/** A round may always delete this many files on a side. */
export const SHARED_DELETE_FREE = 20;
/** Past `SHARED_DELETE_FREE`, the most of what was agreed a round deletes on a side at once. */
export const SHARED_DELETE_SHARE = 0.1;

/** Deletes a round wouldn't make, and why: the files were copied back instead. */
export interface SharedRefusal {
  readonly on: "server" | "host";
  readonly paths: ReadonlyArray<string>;
  readonly why: string;
}

export type SharedStep =
  | {
      readonly kind: "copy";
      readonly from: "server" | "host";
      readonly entry: SharedEntry;
      readonly ifMatch: string;
      /** Both sides changed the file since they agreed: this copy is the later write winning. */
      readonly conflict?: true;
    }
  | {
      /** A lazy machine gets a stand-in for `entry` in place of its body. */
      readonly kind: "standIn";
      readonly entry: SharedEntry;
      readonly ifMatch: string;
      /** In place of the machine's own unchanged file at `ifMatch`, the copy being past its cap. */
      readonly evict?: true;
    }
  | {
      readonly kind: "delete";
      readonly on: "server" | "host";
      readonly path: string;
      readonly ifMatch: string;
      /** It drops a stand-in on the machine, never a file: nothing is lost by it. */
      readonly standIn?: true;
    };

export interface SharedPlan {
  readonly steps: ReadonlyArray<SharedStep>;
  /** The base for paths the round leaves as they are: the same on both sides, or held. */
  readonly settled: Record<string, string>;
  readonly refused: ReadonlyArray<SharedRefusal>;
  /** The base the steps were planned from: none for other copies, less what was refused. */
  readonly agreed: Readonly<Record<string, string>>;
  /**
   * Paths the machine held as stand-ins at the last round and now holds a file of its own at,
   * going up in place of the version it never had: written by path, `>>` included.
   */
  readonly overStandIns?: ReadonlyArray<string>;
  /**
   * The machine's files the round leaves as they are because it couldn't read what the tools
   * deleted: each is still owed, either up or a delete.
   */
  readonly unread: ReadonlyArray<string>;
}

const byPath = (listing: SharedListing) => new Map(listing.entries.map((e) => [e.path, e]));

const topOf = (path: string) => {
  const slash = path.indexOf("/");
  return slash === -1 ? undefined : path.slice(0, slash);
};

/**
 * Why deleting `paths` on a side is too much for one round, or `undefined` when it isn't: more
 * than `SHARED_DELETE_FREE` files and more than `SHARED_DELETE_SHARE` of what was agreed, or every
 * file of a top-level folder that held more than `SHARED_DELETE_FREE`. `emptied` says the copy that
 * lost them lists nothing at all, which is never taken for deletes past one file. A copy of the folder that
 * lost its files reads as deletes like these, whatever made it lose them.
 */
export const tooManyDeletes = (
  paths: ReadonlyArray<string>,
  agreed: Readonly<Record<string, string>>,
  emptied = false,
): string | undefined => {
  if (emptied && paths.length > 1) return `all ${paths.length} files, which left the copy empty`;
  if (paths.length <= SHARED_DELETE_FREE) return undefined;
  const total = Object.keys(agreed).length;
  if (paths.length > total * SHARED_DELETE_SHARE)
    return `${paths.length} of the ${total} files agreed at once`;
  const held = new Map<string, number>();
  for (const path of Object.keys(agreed)) {
    const top = topOf(path);
    if (top !== undefined) held.set(top, (held.get(top) ?? 0) + 1);
  }
  const gone = new Map<string, number>();
  for (const path of paths) {
    const top = topOf(path);
    if (top !== undefined) gone.set(top, (gone.get(top) ?? 0) + 1);
  }
  for (const [top, count] of gone)
    if (count > SHARED_DELETE_FREE && count === held.get(top))
      return `every one of the ${count} files in ${top}/ at once`;
  return undefined;
};

/**
 * What a round should do, from both listings and the base. A base agreed with other copies of the
 * folder than these is no base: the round is a first copy, which carries files both ways and
 * deletes nothing. Deletes on a side that `tooManyDeletes` refuses become copies back to it.
 *
 * `intended` maps a path an agent's tool deleted on purpose to what it removed. That rule comes
 * before every other for a path the control plane lacks. A machine holding exactly the removed
 * version has it deleted, whatever the two last agreed and however many such deletes there are.
 * So has a machine that missed the last changes: one still holding what the two last agreed,
 * when that is an earlier version of the path whose body the store holds, so the delete loses
 * nothing. A machine holding anything else holds an edit, which goes up. `"unknown"` means the
 * tombstones couldn't be read: then the round leaves every file the control plane lacks as it is,
 * neither deleted nor copied up, and names them in `unread`.
 *
 * A stand-in's name (`stand-in.ts`) is never carried, from either side, and a path whose stand-in
 * the machine lists as a plain file (a host from before stand-ins), or as held while it has no file
 * at that path (a stand-in that isn't valid), is held there. A `remote` entry,
 * a stand-in on the machine, never goes up: the control plane's version comes down over it, or,
 * when the control plane has none, the stand-in is dropped, if the two agreed on the path or a
 * tool deleted it: a first copy drops none. Those drops count toward
 * `tooManyDeletes` as any delete on the machine does, past a tool's own deletes, so they can't
 * hide a loss on the control plane; a refused one leaves the stand-in and what was agreed for it.
 * When the tools' deletes can't be read, no stand-in is dropped.
 *
 * Once what a lazy machine keeps would pass its cap (`SharedLazy.capBytes`), files go back to
 * stand-ins: only files the two sides agree on and neither changed, none the round brings or sends,
 * none it is sent at once for being small, those asked for longest ago first and never asked for
 * before any. The machine checks each is still that version before it lets it go (`evict`).
 */
export const planRound = (
  server: SharedListing,
  host: SharedListing,
  base: SharedBase,
  intended: SharedIntended = new Map(),
  lazy?: SharedLazy,
  pinned: ReadonlySet<string> = lazy?.pinned ?? new Set(),
): SharedPlan => {
  const sameCopies = base.server === server.mirror && base.host === host.mirror;
  const agreed = sameCopies ? base.files : {};
  const gone: GoneStandIns = {
    were: !sameCopies ? new Set() : base.remote === undefined ? "unknown" : new Set(base.remote),
    now: [],
  };
  const bodies = lazy === undefined ? undefined : lazyBodies(server, host, lazy);
  const first = planFiles(server, host, agreed, intended, bodies, pinned, gone);
  const refused: SharedRefusal[] = [];
  for (const on of ["server", "host"] as const) {
    const paths = first.steps.flatMap((step) =>
      step.kind === "delete" &&
      step.on === on &&
      !(on === "host" && intended !== "unknown" && intended.has(step.path))
        ? [step.path]
        : [],
    );
    const lost = on === "server" ? host : server;
    const why = tooManyDeletes(paths, agreed, lost.entries.length === 0 && lost.held.length === 0);
    if (why !== undefined) refused.push({ on, paths, why });
  }
  const overStandIns =
    gone.were === "unknown"
      ? []
      : host.entries.flatMap((entry) => {
          const was = agreed[entry.path];
          const s = server.entries.find((candidate) => candidate.path === entry.path);
          return entry.remote !== true &&
            gone.were !== "unknown" &&
            gone.were.has(entry.path) &&
            was !== undefined &&
            entry.sha256 !== was &&
            s?.sha256 === was
            ? [entry.path]
            : [];
        });
  if (refused.length === 0)
    return withLeastAskedEvictedPastCap(
      { ...first, refused, agreed, overStandIns },
      server,
      host,
      lazy,
    );
  const unagreed = new Set(refused.flatMap((r) => r.paths));
  const kept = Object.fromEntries(Object.entries(agreed).filter(([path]) => !unagreed.has(path)));
  const standIns = new Set(
    first.steps.flatMap((step) =>
      step.kind === "delete" && step.standIn === true && unagreed.has(step.path) ? [step.path] : [],
    ),
  );
  const goneAgain: GoneStandIns = { ...gone, now: [] };
  const again = planFiles(server, host, kept, intended, bodies, pinned, goneAgain, standIns);
  for (const path of standIns) {
    const was = agreed[path];
    if (was !== undefined) again.settled[path] = was;
  }
  return withLeastAskedEvictedPastCap(
    { ...again, refused, agreed: kept, overStandIns },
    server,
    host,
    lazy,
  );
};

const withLeastAskedEvictedPastCap = (
  plan: SharedPlan,
  server: SharedListing,
  host: SharedListing,
  lazy: SharedLazy | undefined,
): SharedPlan => {
  if (lazy === undefined) return plan;
  const cap = lazy.capBytes ?? SHARED_FOLDER_MAX_BYTES;
  const onServer = byPath(server);
  const kept = new Map<string, number>();
  for (const entry of host.entries) if (entry.remote !== true) kept.set(entry.path, entry.size);
  const touched = new Set<string>();
  for (const step of plan.steps) {
    const path = step.kind === "delete" ? step.path : step.entry.path;
    touched.add(path);
    if (step.kind === "copy" && step.from === "server") kept.set(path, step.entry.size);
    if (step.kind === "delete" && step.on === "host") kept.delete(path);
  }
  let bytes = [...kept.values()].reduce((sum, size) => sum + size, 0);
  if (bytes <= cap) return plan;
  const small = smallBodies(server);
  const asked = (path: string) => lazy.askedAt?.get(path) ?? Number.NEGATIVE_INFINITY;
  const candidates = host.entries
    .filter((entry) => {
      const s = onServer.get(entry.path);
      return (
        entry.remote !== true &&
        s !== undefined &&
        s.sha256 === entry.sha256 &&
        plan.settled[entry.path] === entry.sha256 &&
        !touched.has(entry.path) &&
        !small.has(entry.path)
      );
    })
    .toSorted((a, b) => asked(a.path) - asked(b.path) || b.size - a.size);
  const steps: SharedStep[] = [...plan.steps];
  for (const entry of candidates) {
    if (bytes <= cap) break;
    steps.push({
      kind: "standIn",
      entry: onServer.get(entry.path)!,
      ifMatch: entry.sha256,
      evict: true,
    });
    bytes -= entry.size;
  }
  return { ...plan, steps };
};

interface GoneStandIns {
  readonly were: ReadonlySet<string> | "unknown";
  readonly now: string[];
}

const planFiles = (
  server: SharedListing,
  host: SharedListing,
  base: Readonly<Record<string, string>>,
  intended: SharedIntended,
  bodies: ReadonlySet<string> | undefined,
  pinned: ReadonlySet<string>,
  gone: GoneStandIns,
  keepStandIns: ReadonlySet<string> = new Set(),
): Pick<SharedPlan, "steps" | "settled" | "unread"> => {
  const bodyFor = (path: string) => bodies === undefined || bodies.has(path);
  const onServer = byPath(server);
  const onHost = byPath(host);
  const held = new Set([...server.held, ...host.held]);
  for (const entry of host.entries) {
    const beside = standingFor(entry.path);
    if (beside !== undefined) held.add(beside);
  }
  const brokenBeside = new Set<string>();
  for (const path of host.held) {
    const beside = standingFor(path);
    if (beside !== undefined && !onHost.has(beside)) {
      held.add(beside);
      brokenBeside.add(beside);
    }
  }
  const paths = new Set([...onServer.keys(), ...onHost.keys(), ...Object.keys(base)]);
  const steps: SharedStep[] = [];
  const settled: Record<string, string> = {};
  const unread: string[] = [];
  for (const path of [...paths].toSorted()) {
    const was = base[path];
    const s = onServer.get(path);
    const h = onHost.get(path);
    if (
      s !== undefined &&
      s.remote !== true &&
      pinned.has(path) &&
      brokenBeside.has(path) &&
      !server.held.includes(path) &&
      !host.held.includes(path)
    ) {
      steps.push({ kind: "copy", from: "server", entry: s, ifMatch: SHARED_ABSENT });
      if (was !== undefined) settled[path] = was;
      continue;
    }
    if (
      held.has(path) ||
      isSharedHeldName(path) ||
      standingFor(path) !== undefined ||
      s?.remote === true
    ) {
      if (was !== undefined) settled[path] = was;
      continue;
    }
    const wasStandIn = gone.were === "unknown" ? was === s?.sha256 : gone.were.has(path);
    if (h === undefined && s !== undefined && wasStandIn) {
      if (was !== undefined) settled[path] = was;
      gone.now.push(path);
      continue;
    }
    if ((s === undefined && !server.complete) || (h === undefined && !host.complete)) {
      if (was !== undefined) settled[path] = was;
      continue;
    }
    if (s?.sha256 === h?.sha256 && h?.remote !== true) {
      if (s !== undefined) settled[path] = s.sha256;
      continue;
    }
    if (h?.remote === true) {
      if (s !== undefined && bodyFor(path))
        steps.push({ kind: "copy", from: "server", entry: s, ifMatch: h.sha256 });
      else if (s !== undefined && s.sha256 === h.sha256) settled[path] = s.sha256;
      else if (s !== undefined) steps.push({ kind: "standIn", entry: s, ifMatch: h.sha256 });
      else if (
        intended !== "unknown" &&
        !keepStandIns.has(path) &&
        (was !== undefined || intended.has(path))
      )
        steps.push({ kind: "delete", on: "host", path, ifMatch: h.sha256, standIn: true });
      else if (was !== undefined) settled[path] = was;
      continue;
    }
    if (s === undefined && h !== undefined && intended === "unknown") {
      if (was !== undefined) settled[path] = was;
      unread.push(path);
      continue;
    }
    const serverChanged = s?.sha256 !== was;
    const hostChanged = h?.sha256 !== was;
    const both = serverChanged && hostChanged ? { conflict: true as const } : {};
    const toHost = (entry: SharedEntry) =>
      steps.push(
        h === undefined && !bodyFor(path)
          ? { kind: "standIn", entry, ifMatch: SHARED_ABSENT }
          : {
              kind: "copy",
              from: "server",
              entry,
              ifMatch: h?.sha256 ?? SHARED_ABSENT,
              ...both,
            },
      );
    const toServer = (entry: SharedEntry) =>
      steps.push({
        kind: "copy",
        from: "host",
        entry,
        ifMatch: s?.sha256 ?? SHARED_ABSENT,
        ...both,
      });
    const tool = intended === "unknown" ? undefined : intended.get(path);
    if (s === undefined && h !== undefined && tool !== undefined) {
      if (oldCopyOf(tool, h.sha256, was))
        steps.push({ kind: "delete", on: "host", path, ifMatch: h.sha256 });
      else toServer(h);
    } else if (serverChanged && !hostChanged) {
      if (s !== undefined) toHost(s);
      else if (h !== undefined) steps.push({ kind: "delete", on: "host", path, ifMatch: h.sha256 });
    } else if (hostChanged && !serverChanged) {
      if (h !== undefined) toServer(h);
      else if (s !== undefined)
        steps.push({ kind: "delete", on: "server", path, ifMatch: s.sha256 });
    } else if (s !== undefined && h !== undefined) {
      if (h.mtimeMs > s.mtimeMs) toServer(h);
      else toHost(s);
    } else if (s !== undefined) {
      toHost(s);
    } else if (h !== undefined) {
      toServer(h);
    }
  }
  return { steps, settled, unread };
};

const copy = (
  source: SharedSide,
  target: SharedSide,
  entry: SharedEntry,
  ifMatch: string,
): Effect.Effect<boolean, unknown> =>
  Effect.gen(function* () {
    let offset = 0;
    for (;;) {
      const part = yield* source.read(entry.path, offset, SHARED_PART_BYTES);
      if (part.sha256 !== entry.sha256 || part.size !== entry.size) return false;
      const bytes = Buffer.byteLength(part.data, "base64");
      const last = offset + bytes >= entry.size;
      const { placed } = yield* target.write({
        path: entry.path,
        offset,
        data: part.data,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        sha256: entry.sha256,
        ifMatch,
      });
      if (last) return placed;
      if (bytes === 0) return false;
      offset += bytes;
    }
  });

export interface SharedRound {
  readonly base: SharedBase;
  readonly copied: number;
  /** Of `copied`, the files that went from the machine to the control plane. */
  readonly copiedUp: number;
  readonly deleted: number;
  /** Steps refused because a side changed meanwhile, or that failed; the next round tries again. */
  readonly deferred: number;
  /** Steps the round never tried: past its budget, or not its kind (`upOnly`). */
  readonly left: number;
  /** Whether the budget ran out with steps left that the round would have taken. */
  readonly cut: boolean;
  /**
   * The machine's files the control plane still lacks: copies up deferred or never tried, or
   * `undefined` when the machine's listing was cut off and there may be more past it.
   */
  readonly unsent: number | undefined;
  /** The paths `unsent` counts, at most `SHARED_UNSENT_NAMED` of them. */
  readonly unsentPaths: ReadonlyArray<string>;
  /** Copies to the machine the round left, deferred or never tried: what it is still owed. */
  readonly owedDown: number;
  readonly refused: ReadonlyArray<SharedRefusal>;
  /** The paths the machine holds as stand-ins once the round is done, as far as it knows. */
  readonly remote: ReadonlyArray<string>;
  /** The paths the machine holds as files once the round is done, as far as it knows. */
  readonly here: ReadonlyArray<string>;
  /** The files the round turned back into stand-ins, the machine's copy being past its cap. */
  readonly evicted: ReadonlyArray<string>;
  /**
   * Of `planRound`'s `overStandIns`, the files the round sent up: each replaced, on every machine,
   * a version the writing machine held only as a stand-in.
   */
  readonly replacedUnseen: ReadonlyArray<{ readonly path: string; readonly replaced: string }>;
  /** The files that went up as the later write of two, with the version each replaced. */
  readonly wonOver: ReadonlyArray<{
    readonly path: string;
    readonly sent: string;
    readonly replaced: string;
  }>;
}

/**
 * How many stand-ins one step of a round places: few enough that a step, two flushes to disk
 * each, ends well inside the round's budget on a slow disk.
 */
export const SHARED_STAND_INS_A_STEP = 50;

/** How many of the machine's unsent files a round names. */
export const SHARED_UNSENT_NAMED = 50;

/** How much one round may do before it stops, so the next lists both sides again. */
export interface SharedBudget {
  readonly steps: number;
  /** Time for steps, counted once both sides are listed; the first step is always tried. */
  readonly within: Duration.Input;
  /** A time, in epoch milliseconds, past which no step starts, listings included. */
  readonly until?: number;
  /** Ends the round at the next step when true: a stop's flush is waiting for it, say. */
  readonly enough?: () => boolean;
}

/**
 * A round's budget: short enough that a machine's own new files leave it, and newer files reach
 * it, within seconds of a first copy starting, rather than after the whole folder.
 */
export const SHARED_ROUND_BUDGET: SharedBudget = { steps: 200, within: Duration.seconds(20) };

/**
 * How many files over 64 KiB a round copies at once, within one stage and size class: a file's own
 * parts still go one after another. Deletes go one at a time, and so do files of 64 KiB or less:
 * the notes and handoffs agents leave each other, which arrive strictly newest first.
 */
export const SHARED_COPIES_AT_ONCE = 3;

const pathOf = (step: SharedStep) => (step.kind === "delete" ? step.path : step.entry.path);
const up = (step: SharedStep) => step.kind === "copy" && step.from === "host";

const KIB = 1024;
const sizeClass = (size: number) => (size <= 64 * KIB ? 0 : size <= KIB * KIB ? 1 : 2);
const classOf = (step: SharedStep) => (step.kind === "copy" ? sizeClass(step.entry.size) : 0);
const NONE_ASKED: ReadonlySet<string> = new Set();
const stageOf = (step: SharedStep, asked: ReadonlySet<string>) => {
  if (step.kind === "delete") return 0;
  if (step.kind === "copy" && step.from === "server" && asked.has(step.entry.path)) return 0.5;
  if (step.kind === "standIn") return step.evict === true ? 2 : 4;
  if (step.from === "host") return 1;
  return step.entry.size <= SHARED_LAZY_SMALL_BYTES ? 3 : 5;
};

/**
 * Deletes, then copies to the machine of files `asked` for by name, which someone there waits for,
 * then every copy from the machine, then evictions of a lazy machine past its cap, then
 * copies to it of files of
 * `SHARED_LAZY_SMALL_BYTES` or less, then a lazy machine's stand-ins, then the larger copies to it;
 * each copy by size class (up to 64 KiB, up to 1 MiB, larger), newest first within one, and of
 * the same time the smaller first.
 */
export const inRoundOrder = (
  steps: ReadonlyArray<SharedStep>,
  asked: ReadonlySet<string> = NONE_ASKED,
): SharedStep[] =>
  steps.toSorted((a, b) => {
    const stage = stageOf(a, asked) - stageOf(b, asked);
    if (stage !== 0 || a.kind === "delete" || b.kind === "delete") return stage;
    return (
      classOf(a) - classOf(b) || b.entry.mtimeMs - a.entry.mtimeMs || a.entry.size - b.entry.size
    );
  });

/**
 * One round between the control plane's copy and a machine's mirror. The whole plan is made, and
 * `tooManyDeletes` decided on it, before any step; then the steps start in `inRoundOrder` until
 * the budget runs out: the deletes, then the copies down of files asked for by name, then the
 * copies up, then a lazy machine's stand-ins, in batches of `SHARED_STAND_INS_A_STEP` a step
 * each, then the other copies down, each stage and size
 * class within it done before the next starts, and `SHARED_COPIES_AT_ONCE` copies of files over
 * 64 KiB at a time. A step never tried keeps what was agreed for its path, as a deferred one does,
 * and a copy under way when the budget ran out still finishes, so a cut round's base implies no
 * delete. `upOnly` takes only the copies from the machine: a stop's last round, which must finish
 * in seconds and leaves the rest for when it is back.
 */
export const syncRound = (
  server: SharedSide,
  host: SharedSide,
  base: SharedBase,
  budget: SharedBudget = SHARED_ROUND_BUDGET,
  options: {
    readonly upOnly?: boolean;
    /**
     * What agents' tools deleted on purpose (`planRound`'s `intended`), read once both sides are
     * listed, so a delete the listing already shows is never missing from it.
     */
    readonly intended?: Effect.Effect<ReadonlyMap<string, SharedToolDelete> | undefined>;
    /** Told the plan before any step: the shared store keeps what the steps will replace. */
    readonly planned?: (
      plan: SharedPlan,
      server: SharedListing,
      host: SharedListing,
    ) => Effect.Effect<void>;
    /**
     * The machine keeps a lazy copy: it gets bodies only for `lazyBodies`, stand-ins for the rest.
     * Taken only when the machine's side can place stand-ins; otherwise the round is a full one.
     */
    readonly lazy?: SharedLazy;
  } = {},
): Effect.Effect<SharedRound, unknown> =>
  Effect.gen(function* () {
    const within = Duration.toMillis(budget.within);
    const [onServer, onHost] = yield* Effect.all([server.list, host.list], {
      concurrency: 2,
    });
    const intended =
      options.intended === undefined
        ? new Map<string, SharedToolDelete>()
        : yield* options.intended;
    const lazy = host.placeStandIns === undefined ? undefined : options.lazy;
    const plan = planRound(
      onServer,
      onHost,
      base,
      intended ?? "unknown",
      lazy,
      options.lazy?.pinned,
    );
    const remote = new Set(onHost.entries.flatMap((e) => (e.remote === true ? [e.path] : [])));
    const here = new Set(onHost.entries.flatMap((e) => (e.remote === true ? [] : [e.path])));
    const evicted: string[] = [];
    const sentUp = new Set<string>();
    if (options.planned !== undefined) yield* options.planned(plan, onServer, onHost);
    const planned = yield* Clock.currentTimeMillis;
    const next: Record<string, string> = { ...plan.settled };
    let copied = 0;
    let copiedUp = 0;
    let deleted = 0;
    let deferred = 0;
    let left = 0;
    let cut = false;
    let unsent = 0;
    const unsentPaths: string[] = [];
    let owedDown = 0;
    let tried = 0;
    const owe = (step: SharedStep) => {
      if (step.kind === "delete") return;
      if (step.kind === "standIn" || step.from === "server") owedDown += 1;
      else {
        unsent += 1;
        if (unsentPaths.length < SHARED_UNSENT_NAMED) unsentPaths.push(step.entry.path);
      }
    };
    const keepBase = (path: string) => {
      const was = plan.agreed[path];
      if (was !== undefined) next[path] = was;
    };
    const budgetLetsStartAt = (now: number) => {
      if (!cut)
        cut =
          tried >= budget.steps ||
          (tried > 0 && now - planned >= within) ||
          (budget.until !== undefined && now >= budget.until) ||
          budget.enough?.() === true;
      if (cut) return false;
      tried += 1;
      return true;
    };
    const take = (step: SharedStep) =>
      Effect.gen(function* () {
        const wanted = options.upOnly !== true || up(step);
        const now = yield* Clock.currentTimeMillis;
        if (!wanted || !budgetLetsStartAt(now)) {
          keepBase(pathOf(step));
          left += 1;
          owe(step);
          return;
        }
        if (step.kind === "copy") {
          const [source, target] = step.from === "server" ? [server, host] : [host, server];
          const placed = yield* copy(source, target, step.entry, step.ifMatch).pipe(
            Effect.catch(() => Effect.succeed(false)),
          );
          if (placed) {
            next[step.entry.path] = step.entry.sha256;
            copied += 1;
            if (up(step)) {
              copiedUp += 1;
              sentUp.add(step.entry.path);
            } else {
              remote.delete(step.entry.path);
              here.add(step.entry.path);
            }
          } else {
            keepBase(step.entry.path);
            deferred += 1;
            owe(step);
          }
        } else if (step.kind === "delete") {
          const side = step.on === "server" ? server : host;
          const { removed } = yield* side
            .remove(step.path, step.ifMatch)
            .pipe(Effect.catch(() => Effect.succeed({ removed: false })));
          if (removed) {
            deleted += 1;
            if (step.on === "host") {
              remote.delete(step.path);
              here.delete(step.path);
            }
          } else {
            keepBase(step.path);
            deferred += 1;
          }
        }
      });
    for (const path of plan.unread) {
      deferred += 1;
      unsent += 1;
      if (unsentPaths.length < SHARED_UNSENT_NAMED) unsentPaths.push(path);
    }
    const asked = options.lazy?.pinned ?? NONE_ASKED;
    const ordered = inRoundOrder(plan.steps, asked);
    const groups: SharedStep[][] = [];
    for (const step of ordered) {
      const last = groups.at(-1)?.[0];
      if (
        last !== undefined &&
        stageOf(last, asked) === stageOf(step, asked) &&
        classOf(last) === classOf(step)
      )
        groups.at(-1)!.push(step);
      else groups.push([step]);
    }
    const placeStandIns = (steps: ReadonlyArray<SharedStep & { kind: "standIn" }>) =>
      Effect.gen(function* () {
        if (!budgetLetsStartAt(yield* Clock.currentTimeMillis)) {
          for (const step of steps) {
            keepBase(step.entry.path);
            left += 1;
            owe(step);
          }
          return;
        }
        const placed = yield* host.placeStandIns!(
          steps.map(({ entry: { path, sha256, size, mtimeMs }, ifMatch, evict }) => ({
            path,
            sha256,
            size,
            mtimeMs,
            ifMatch,
            ...(evict === true ? { evict } : {}),
          })),
        ).pipe(Effect.catch(() => Effect.succeed<ReadonlyArray<boolean>>([])));
        for (const [index, step] of steps.entries()) {
          if (placed[index] === true) {
            next[step.entry.path] = step.entry.sha256;
            remote.add(step.entry.path);
            here.delete(step.entry.path);
            if (step.evict === true) evicted.push(step.entry.path);
          } else {
            keepBase(step.entry.path);
            deferred += 1;
            owe(step);
          }
        }
      });
    for (const steps of groups) {
      if (steps[0]!.kind === "standIn") {
        const standIns = steps.flatMap((step) => (step.kind === "standIn" ? [step] : []));
        if (options.upOnly === true)
          for (const step of standIns) {
            keepBase(step.entry.path);
            left += 1;
            owe(step);
          }
        else
          for (let at = 0; at < standIns.length; at += SHARED_STAND_INS_A_STEP)
            yield* placeStandIns(standIns.slice(at, at + SHARED_STAND_INS_A_STEP));
        continue;
      }
      let at = 0;
      const runner = Effect.gen(function* () {
        while (at < steps.length) yield* take(steps[at++]!);
      });
      const runners = classOf(steps[0]!) > 0 ? Math.min(SHARED_COPIES_AT_ONCE, steps.length) : 1;
      yield* Effect.all(
        Array.from({ length: runners }, () => runner),
        { concurrency: "unbounded", discard: true },
      );
    }
    return {
      base: {
        files: next,
        server: onServer.mirror,
        host: onHost.mirror,
        remote: [...remote].toSorted(),
      },
      copied,
      copiedUp,
      deleted,
      deferred,
      left,
      cut,
      unsent: onHost.complete ? unsent : undefined,
      unsentPaths,
      owedDown,
      refused: plan.refused,
      remote: [...remote],
      here: [...here],
      evicted,
      replacedUnseen: (plan.overStandIns ?? []).flatMap((path) =>
        sentUp.has(path) && plan.agreed[path] !== undefined
          ? [{ path, replaced: plan.agreed[path] }]
          : [],
      ),
      wonOver: plan.steps.flatMap((step) =>
        step.kind === "copy" && up(step) && step.conflict && sentUp.has(step.entry.path)
          ? [{ path: step.entry.path, sent: step.entry.sha256, replaced: step.ifMatch }]
          : [],
      ),
    };
  });
