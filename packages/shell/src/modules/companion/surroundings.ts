import type {
  CompanionDndChoice,
  CompanionQuiet,
  CompanionSurroundings,
} from "@gram/contracts/desktop-bridge";

import type { Box } from "./geometry.ts";

/** The window Hyprland has focused, as far as the companion's surroundings need it. */
export interface ActiveWindow {
  readonly address: string;
  readonly pid: number;
  readonly title: string;
  readonly className: string;
  readonly fullscreen: boolean;
  readonly maximized: boolean;
  readonly floating: boolean;
  readonly box: Box;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

const pair = (value: unknown): readonly [number, number] | undefined =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number"
    ? [value[0], value[1]]
    : undefined;

const parse = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

/** `j/activewindow`'s answer; nothing focused is `undefined`. */
export function readActiveWindow(json: string): ActiveWindow | undefined {
  const value = record(parse(json));
  if (value === undefined) return undefined;
  const { address, pid, title, fullscreen, floating } = value;
  const className = value["class"];
  const at = pair(value["at"]);
  const size = pair(value["size"]);
  if (
    typeof address !== "string" ||
    address === "" ||
    typeof pid !== "number" ||
    typeof title !== "string" ||
    typeof className !== "string" ||
    at === undefined ||
    size === undefined
  )
    return undefined;
  return {
    address,
    pid,
    title,
    className,
    fullscreen: fullscreen === 2 || fullscreen === true,
    maximized: fullscreen === 1,
    floating: floating === true,
    box: { x: at[0], y: at[1], width: size[0], height: size[1] },
  };
}

/** The classes of the mapped, unhidden windows on a workspace some monitor shows, lower-cased. */
export function visibleClasses(clientsJson: string, monitorsJson: string): readonly string[] {
  const monitors = parse(monitorsJson);
  const shown = new Set<number>();
  if (Array.isArray(monitors))
    for (const monitor of monitors) {
      const active = record(record(monitor)?.["activeWorkspace"]);
      if (typeof active?.["id"] === "number") shown.add(active["id"]);
      const special = record(record(monitor)?.["specialWorkspace"]);
      if (typeof special?.["id"] === "number" && special["id"] !== 0) shown.add(special["id"]);
    }
  const clients = parse(clientsJson);
  if (!Array.isArray(clients)) return [];
  const classes = new Set<string>();
  for (const entry of clients) {
    const client = record(entry);
    const workspace = record(client?.["workspace"]);
    const className = client?.["class"];
    if (
      client === undefined ||
      typeof className !== "string" ||
      className === "" ||
      client["mapped"] === false ||
      client["hidden"] === true ||
      typeof workspace?.["id"] !== "number" ||
      !shown.has(workspace["id"])
    )
      continue;
    classes.add(className.toLowerCase());
  }
  return [...classes].toSorted();
}

/**
 * Whether Hyprland's `j/monitors` says some output is being copied by a screen share now: since
 * 0.57 a monitor lists `RECORD` among why direct scanout is blocked while any live share session
 * (an output, region, window or workspace) copies it. Older versions don't say, which reads false;
 * an answer that isn't a list of monitors is `undefined`: nothing can be told from it.
 */
export function recordingIn(monitorsJson: string): boolean | undefined {
  const monitors = parse(monitorsJson);
  if (!Array.isArray(monitors)) return undefined;
  return monitors.some((monitor) => {
    const why = record(monitor)?.["directScanoutBlockedBy"];
    if (Array.isArray(why)) return why.includes("RECORD");
    return typeof why === "string" && why.split(/[\s,]+/u).includes("RECORD");
  });
}

/**
 * Whether a `screencast>>STATE,OWNER` line says a share started (`true`) or stopped (`false`);
 * `undefined` for any other line.
 */
export function screencastOf(line: string): boolean | undefined {
  const match = /^screencast>>(\d+),/.exec(line);
  return match === null ? undefined : match[1] !== "0";
}

/** The events after which the focused window, its fullscreen or the visible windows may differ. */
export const isSurroundingsEvent = (line: string): boolean =>
  /^(activewindow(v2)?|fullscreen|openwindow|closewindow|workspace(v2)?|focusedmon(v2)?|movewindow(v2)?|changefloatingmode|pin|activespecial(v2)?)>>/.test(
    line,
  );

/** Hyprland's own events are activity, but not those it sends on its own (a monitor coming). */
export const isPersonEvent = (line: string): boolean =>
  /^(activewindow(v2)?|workspace(v2)?|focusedmon(v2)?|openwindow|closewindow|fullscreen)>>/.test(
    line,
  );

/** Surroundings a page is told, the same twice is no news. */
export const sameSurroundings = (a: CompanionSurroundings, b: CompanionSurroundings): boolean =>
  a.fullscreen === b.fullscreen &&
  a.sharing === b.sharing &&
  a.watched === b.watched &&
  a.idleSince === b.idleSince &&
  a.classes.length === b.classes.length &&
  a.classes.every((each, index) => each === b.classes[index]);

/**
 * When the person went idle, from how long the system says they've been idle, or `undefined`
 * while they're active (idle less than `afterMs`).
 */
export const idleSinceOf = (idleMs: number, now: number, afterMs: number): number | undefined =>
  idleMs >= afterMs ? now - idleMs : undefined;

/** Keeps `idleSince` steady through polls: the same idle stretch keeps the time it began. */
export const steadyIdle = (
  before: number | undefined,
  next: number | undefined,
  toleranceMs: number,
): number | undefined =>
  before !== undefined && next !== undefined && Math.abs(before - next) <= toleranceMs
    ? before
    : next;

const DND_CHOICES: readonly CompanionDndChoice[] = [
  "30m",
  "1h",
  "morning",
  "off-until-turned-off",
  "end",
];

export const isDndChoice = (value: unknown): value is CompanionDndChoice =>
  typeof value === "string" && (DND_CHOICES as readonly string[]).includes(value);

/** The quiet a page reported, held to its shape; anything else is no report. */
export function readQuiet(input: unknown): CompanionQuiet | undefined {
  const value = record(input);
  if (value === undefined) return undefined;
  const { dnd, waiting } = value;
  const until =
    dnd === "off" || dnd === undefined || (typeof dnd === "number" && Number.isFinite(dnd))
      ? dnd
      : null;
  if (until === null || typeof waiting !== "number" || !Number.isInteger(waiting) || waiting < 0)
    return undefined;
  return { dnd: until, waiting: Math.min(waiting, 999) };
}
