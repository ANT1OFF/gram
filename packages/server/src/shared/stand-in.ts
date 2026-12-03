import { isSharedHeldName, isSharedPath, SHARED_FILE_MAX_BYTES } from "@gram/contracts/server";

/**
 * What a lazy machine's copy of the shared folder puts beside a file it doesn't hold: `<name>` and
 * this suffix. The real path never holds anything but the file's own bytes, so a script or viewer
 * never reads a stand-in as content; `ls` shows the stand-in, and `cat` of it says how to fetch.
 */
export const STAND_IN_SUFFIX = ".gram-remote";

/** The most bytes a stand-in takes: one a listing finds larger is not one Gram wrote. */
export const STAND_IN_MAX_BYTES = 16 * 1024;
/** The fewest bytes a stand-in takes: its fixed words alone come to more. */
export const STAND_IN_MIN_BYTES = 200;

const MACHINE_LINE = "gram-remote 1 ";
const WRITER_MAX = 80;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The version of a file a stand-in stands for, as the control plane's copy has it. */
export interface SharedStandIn {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly mtimeMs: number;
  /** Its version in the folder's log, when the log was read. */
  readonly version?: number;
  /** The title of the thread that wrote it, when the log names one. */
  readonly writer?: string;
}

/** The stand-in's name for the file at `path`. */
export const standInName = (path: string): string => `${path}${STAND_IN_SUFFIX}`;

/** The path a name stands in for, when it ends in `STAND_IN_SUFFIX` and something precedes it. */
export const standingFor = (name: string): string | undefined =>
  name.endsWith(STAND_IN_SUFFIX) && name.length > STAND_IN_SUFFIX.length
    ? name.slice(0, -STAND_IN_SUFFIX.length)
    : undefined;

const sizeText = (bytes: number) => {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 2 ** 20) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 2 ** 20).toFixed(1)} MiB`;
};

const whenText = (ms: number) => {
  const at = new Date(ms);
  const hh = String(at.getUTCHours()).padStart(2, "0");
  const mm = String(at.getUTCMinutes()).padStart(2, "0");
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()} ${hh}:${mm} UTC`;
};

// oxlint-disable-next-line no-control-regex -- control characters are what it replaces
const writerText = (writer: string) => writer.replace(/[\u0000-\u001f\u007f"]/g, " ").trim();

const isWhole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const canonical = (standIn: SharedStandIn): SharedStandIn => {
  const writer =
    standIn.writer === undefined ? "" : writerText(standIn.writer).slice(0, WRITER_MAX).trim();
  return {
    path: standIn.path,
    sha256: standIn.sha256,
    size: standIn.size,
    mtimeMs: standIn.mtimeMs,
    ...(standIn.version === undefined ? {} : { version: standIn.version }),
    ...(writer === "" ? {} : { writer }),
  };
};

/**
 * A stand-in's text: three lines for whoever reads it, then one Gram reads back. The last line
 * carries everything the others say, so `parseStandIn` can tell a stand-in Gram wrote from one
 * that was edited since.
 */
export const standInText = (standIn: SharedStandIn): string => {
  const kept = canonical(standIn);
  const by = kept.writer === undefined ? "" : ` by thread "${kept.writer}"`;
  const version = kept.version === undefined ? "" : ` (version ${kept.version})`;
  return [
    `${kept.path} is in the shared folder but not on this machine.`,
    `${sizeText(kept.size)}, written ${whenText(kept.mtimeMs)}${by}${version}.`,
    `Fetch it with shared_get {paths: ["<shared>/${kept.path}"]}.`,
    `${MACHINE_LINE}${JSON.stringify(kept)}`,
    "",
  ].join("\n");
};

/**
 * The version a stand-in named `name` (its path in the folder) stands for, or `undefined` when it
 * isn't one Gram wrote for that name: unreadable, edited since, renamed from another file's
 * stand-in, or naming a path the folder can't carry. What isn't a stand-in is never taken as one:
 * the caller holds its path rather than read it as the file being gone. An edit that keeps every
 * line consistent with the last still reads as a stand-in, for the version it now names: that is
 * only ever compared with the control plane's own, never taken as the file's content.
 */
export const parseStandIn = (name: string, text: string): SharedStandIn | undefined => {
  const standIn = parseStandInText(text);
  return standIn !== undefined && standIn.path === standingFor(name) ? standIn : undefined;
};

/**
 * The version a stand-in's text stands for, wherever the file holding it is: `parseStandIn`
 * without the check of its own name. What a stand-in moved or renamed by an agent still names.
 */
export const parseStandInText = (text: string): SharedStandIn | undefined => {
  if (Buffer.byteLength(text) > STAND_IN_MAX_BYTES) return undefined;
  const lines = text.split("\n");
  const machine = lines.at(-2);
  if (lines.length !== 5 || machine?.startsWith(MACHINE_LINE) !== true) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(machine.slice(MACHINE_LINE.length));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || !("path" in parsed)) return undefined;
  const fields: Partial<Record<string, unknown>> = { ...parsed };
  const { path, sha256, size, mtimeMs, version, writer } = fields;
  if (typeof path !== "string" || standingFor(path) !== undefined) return undefined;
  if (!isSharedPath(path) || isSharedHeldName(path)) return undefined;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return undefined;
  if (!isWhole(size) || size > SHARED_FILE_MAX_BYTES) return undefined;
  if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs) || mtimeMs < 0) return undefined;
  if (version !== undefined && !isWhole(version)) return undefined;
  if (writer !== undefined && typeof writer !== "string") return undefined;
  const standIn: SharedStandIn = {
    path,
    sha256,
    size,
    mtimeMs,
    ...(version === undefined ? {} : { version }),
    ...(writer === undefined ? {} : { writer }),
  };
  return standInText(standIn) === text ? standIn : undefined;
};
