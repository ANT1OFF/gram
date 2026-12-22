import {
  COMPANION_ALL_WORKSPACES,
  COMPANION_MAX_HEIGHT,
  COMPANION_MAX_WIDTH,
  type CompanionCorner,
  type CompanionWorkspaces,
} from "@gram/contracts/desktop-bridge";

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The companion window's size at rest: the icon and its margin. */
export const RESTING_SIZE = 64;

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), Math.max(low, high));

/** `box` moved inside `area`, whole when it fits and from the top-left when it doesn't. */
export const within = (box: Box, area: Box): Box => ({
  ...box,
  x: clamp(box.x, area.x, area.x + area.width - box.width),
  y: clamp(box.y, area.y, area.y + area.height - box.height),
});

const sizeOf = (value: unknown, max: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.round(clamp(value, RESTING_SIZE, max))
    : RESTING_SIZE;

const roomOf = (value: unknown, max: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(clamp(value, 0, max)) : 0;

const isCorner = (value: unknown): value is CompanionCorner =>
  value === "top-left" ||
  value === "top-right" ||
  value === "bottom-left" ||
  value === "bottom-right";

const readScale = (input: unknown): number | undefined => {
  const scale =
    typeof input === "object" && input !== null && "scale" in input ? input.scale : undefined;
  return typeof scale === "number" && Number.isFinite(scale) && scale >= 0.25 && scale <= 8
    ? scale
    : undefined;
};

/**
 * A fit request as the page sent it, or `undefined` when it isn't one. Its size is in the page's
 * CSS pixels; `scale` is the page's device pixel ratio, when the preload added it.
 */
export function readFit(input: unknown):
  | {
      readonly width: number;
      readonly height: number;
      readonly corner: CompanionCorner;
      readonly scale?: number;
      readonly room?: { readonly width: number; readonly height: number };
    }
  | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const corner = "corner" in input ? input.corner : undefined;
  if (!isCorner(corner)) return undefined;
  const scale = readScale(input);
  const width = sizeOf("width" in input ? input.width : undefined, COMPANION_MAX_WIDTH);
  const height = sizeOf("height" in input ? input.height : undefined, COMPANION_MAX_HEIGHT);
  const room = "room" in input ? input.room : undefined;
  return {
    width,
    height,
    corner,
    ...(scale !== undefined ? { scale } : {}),
    ...(typeof room === "object" && room !== null
      ? {
          room: {
            width: roomOf("width" in room ? room.width : undefined, COMPANION_MAX_WIDTH - width),
            height: roomOf(
              "height" in room ? room.height : undefined,
              COMPANION_MAX_HEIGHT - height,
            ),
          },
        }
      : {}),
  };
}

const MAX_WORKSPACES = 50;
const MAX_NAME = 120;
const MAX_ID = 700;

const plainText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  ![...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/**
 * The workspaces list as the page sent it, for a native menu: at most 50, each with an id and a
 * short name and no control characters, and a current one only when it is listed. `undefined` when it
 * isn't one.
 */
export function readWorkspaces(input: unknown): CompanionWorkspaces | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const list = "workspaces" in input ? input.workspaces : undefined;
  if (!Array.isArray(list)) return undefined;
  const workspaces = namedEntries(list);
  const sent = "focuses" in input ? input.focuses : undefined;
  const focuses = Array.isArray(sent) ? namedEntries(sent) : [];
  const kept = "hosted" in input ? input.hosted : undefined;
  const hosted = Array.isArray(kept) ? namedEntries(kept) : [];
  const current = "current" in input ? input.current : undefined;
  return {
    workspaces,
    ...(hosted.length === 0 ? {} : { hosted }),
    ...(focuses.length === 0 ? {} : { focuses }),
    current:
      current === COMPANION_ALL_WORKSPACES ||
      (typeof current === "string" &&
        [...workspaces, ...focuses, ...hosted].some((each) => each.id === current))
        ? current
        : undefined,
  };
}

const namedEntries = (list: readonly unknown[]): { id: string; name: string }[] =>
  list.slice(0, MAX_WORKSPACES).flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const id = "id" in entry ? entry.id : undefined;
    const name = "name" in entry ? entry.name : undefined;
    return plainText(id, MAX_ID) && plainText(name, MAX_NAME) ? [{ id, name }] : [];
  });

/** A drag step as the page sent it, or `undefined`. */
export function readStep(input: unknown): { readonly dx: number; readonly dy: number } | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const dx = "dx" in input ? input.dx : undefined;
  const dy = "dy" in input ? input.dy : undefined;
  return typeof dx === "number" &&
    typeof dy === "number" &&
    Number.isFinite(dx) &&
    Number.isFinite(dy)
    ? { dx: Math.round(clamp(dx, -4000, 4000)), dy: Math.round(clamp(dy, -4000, 4000)) }
    : undefined;
}

/** A stored point, or `undefined`. */
export function readPoint(input: unknown): { readonly x: number; readonly y: number } | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const x = "x" in input ? input.x : undefined;
  const y = "y" in input ? input.y : undefined;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : undefined;
}

/** A grip is relative to the resting square, or the window for older callers. */
export function readGrip(input: unknown) {
  const point = readPoint(input);
  if (point === undefined) return undefined;
  const corner =
    typeof input === "object" && input !== null && "corner" in input ? input.corner : undefined;
  return { ...point, corner: isCorner(corner) ? corner : undefined, scale: readScale(input) };
}

/**
 * `current` resized to `width` × `height` with `corner` held still, kept inside `area`. With
 * `room` it then reaches that much further from the corner, as far as `area` goes and no further,
 * so asking for room never moves the corner.
 */
export function fitBox(
  current: Box,
  size: {
    readonly width: number;
    readonly height: number;
    readonly corner: CompanionCorner;
    readonly room?: { readonly width: number; readonly height: number };
  },
  area: Box,
): Box {
  const right = size.corner.endsWith("right");
  const bottom = size.corner.startsWith("bottom");
  const fitted = within(
    {
      x: right ? current.x + current.width - size.width : current.x,
      y: bottom ? current.y + current.height - size.height : current.y,
      width: size.width,
      height: size.height,
    },
    area,
  );
  if (size.room === undefined) return fitted;
  const wider = clamp(
    size.room.width,
    0,
    right ? fitted.x - area.x : area.x + area.width - fitted.x - fitted.width,
  );
  const taller = clamp(
    size.room.height,
    0,
    bottom ? fitted.y - area.y : area.y + area.height - fitted.y - fitted.height,
  );
  return {
    x: right ? fitted.x - wider : fitted.x,
    y: bottom ? fitted.y - taller : fitted.y,
    width: fitted.width + wider,
    height: fitted.height + taller,
  };
}

/** Where the companion first shows: the top-right of `area`, inset a little. */
export const startBox = (area: Box): Box => ({
  x: area.x + area.width - RESTING_SIZE - 16,
  y: area.y + 16,
  width: RESTING_SIZE,
  height: RESTING_SIZE,
});

/** The icon inside the companion window: its resting square, in the corner the window grows from. */
export const iconOf = (window: Box, corner: CompanionCorner, side = RESTING_SIZE): Box => ({
  x: corner.endsWith("right") ? window.x + window.width - side : window.x,
  y: corner.startsWith("bottom") ? window.y + window.height - side : window.y,
  width: side,
  height: side,
});

/** The corner of `area` that `box` sits nearest: where the icon goes, so the window grows inward. */
export const cornerIn = (box: Box, area: Box): CompanionCorner => {
  const right = box.x + box.width / 2 > area.x + area.width / 2;
  const bottom = box.y + box.height / 2 > area.y + area.height / 2;
  return `${bottom ? "bottom" : "top"}-${right ? "right" : "left"}`;
};
