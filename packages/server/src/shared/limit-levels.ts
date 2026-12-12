import { SHARED_CLEAR_SHARE, SHARED_NEAR_SHARE } from "@gram/contracts/server";
import { DAY_MS } from "../zone-time.ts";

/** A level of a shared folder's limit a person is told of: past `SHARED_NEAR_SHARE`, or at it. */
export type LimitLevel = "near" | "limit";

/** What a person was last told of a folder's limit, and when (epoch milliseconds). */
export interface ToldLevel {
  readonly level: LimitLevel;
  readonly at: number;
}

/**
 * Under this share of a limit, a folder told it was at the limit is clear of it: told again when
 * it reaches the limit again. For 5,000 files, 4,750.
 */
export const LIMIT_CLEAR_SHARE = 0.95;
/**
 * Under `SHARED_CLEAR_SHARE` (75%), a folder told it was near its limit is clear of it: told
 * again when it passes `SHARED_NEAR_SHARE` (80%) again. For 5,000 files, 3,750 and 4,000.
 */
export const NEAR_CLEAR_SHARE = SHARED_CLEAR_SHARE;
/** How long a folder still near its limit goes before the person is told again: a day. */
export const NEAR_REPEAT_MS = DAY_MS;
/** How long a folder still at its limit, where files stop syncing, goes before it is told again. */
export const LIMIT_REPEAT_MS = 6 * 60 * 60 * 1000;
/** How long a copy's count stands for the folder after its last round: a copy away longer is left out. */
export const COPY_FRESH_MS = 10 * 60 * 1000;

const RANK: Record<LimitLevel | "ok", number> = { ok: 0, near: 1, limit: 2 };

/** The level `used` of `max` reaches now, `hit` when a write was refused for want of room. */
export const levelOf = (used: number, max: number, hit: boolean): LimitLevel | "ok" =>
  hit || used >= max ? "limit" : used >= max * SHARED_NEAR_SHARE ? "near" : "ok";

/**
 * What a person is told of a folder at `used` of `max` at `now`, after `told`: a level reached
 * above the one told, the same level again once it has dropped under that level's clear line and
 * risen again, or once `NEAR_REPEAT_MS` (near) or `LIMIT_REPEAT_MS` (limit) has passed with it still
 * there. `told` is what to keep, `tell` the level to tell, if any.
 */
export const nextTold = (
  told: ToldLevel | undefined,
  used: number,
  max: number,
  hit: boolean,
  now: number,
): { readonly told: ToldLevel | undefined; readonly tell: LimitLevel | undefined } => {
  const reached = levelOf(used, max, hit);
  let kept = told;
  if (kept?.level === "limit" && !hit && used < max * LIMIT_CLEAR_SHARE)
    kept = used >= max * NEAR_CLEAR_SHARE ? { level: "near", at: kept.at } : undefined;
  if (kept?.level === "near" && used < max * NEAR_CLEAR_SHARE) kept = undefined;
  if (reached === "ok") return { told: kept, tell: undefined };
  const again = reached === "limit" ? LIMIT_REPEAT_MS : NEAR_REPEAT_MS;
  if (
    kept === undefined ||
    RANK[reached] > RANK[kept.level] ||
    (reached === kept.level && now - kept.at >= again)
  )
    return { told: { level: reached, at: now }, tell: reached };
  return { told: kept, tell: undefined };
};

/** `told` as the string kept for it across restarts; `"ok"` for nothing told. */
export const encodeTold = (told: ToldLevel | undefined) =>
  told === undefined ? "ok" : `${told.level} ${told.at}`;

/** A kept string read back; `undefined` for one that isn't a level. */
export const decodeTold = (text: string | undefined): ToldLevel | undefined => {
  const [level, at] = (text ?? "").split(" ");
  if (level !== "near" && level !== "limit") return undefined;
  const when = Number(at);
  return { level, at: Number.isFinite(when) ? when : 0 };
};

/** The key a workspace's folder-wide `kind` level is kept under. */
export const folderKey = (kind: "files" | "bytes", workspaceId: string) =>
  `${kind} folder ${workspaceId}`;

/**
 * Folds the levels kept per copy before they were kept per folder (`files <copy> <workspace>`,
 * valued `near` or `limit`) into one per folder, the highest, told at `now`: so the first start
 * after the change doesn't tell again what was told. Answers whether `told` changed.
 */
export const foldCopyLevels = (told: Map<string, string>, now: number) => {
  let changed = false;
  for (const [key, value] of told) {
    const parts = key.split(" ");
    const [kind, copy, workspaceId] = parts;
    if (parts.length !== 3 || (kind !== "files" && kind !== "bytes") || copy === "folder") continue;
    if (value !== "near" && value !== "limit") continue;
    told.delete(key);
    changed = true;
    const into = folderKey(kind, workspaceId!);
    const before = decodeTold(told.get(into));
    if (before === undefined || RANK[value] > RANK[before.level])
      told.set(into, encodeTold({ level: value, at: now }));
  }
  return changed;
};

const pathOrder = (a: string, b: string) => {
  const left = a.split("/");
  const right = b.split("/");
  for (let n = 0; n < Math.min(left.length, right.length); n += 1)
    if (left[n] !== right[n]) return left[n]! < right[n]! ? -1 : 1;
  return left.length - right.length;
};

/** The last of `paths` in the order a copy lists its files, folder by folder, names sorted. */
export const lastInListOrder = (paths: Iterable<string>) => {
  let last: string | undefined;
  for (const path of paths) if (last === undefined || pathOrder(path, last) > 0) last = path;
  return last;
};
