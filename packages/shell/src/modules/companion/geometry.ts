import {
  COMPANION_ALL_WORKSPACES,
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
const MAX_HEIGHT = 800;
const MAX_WIDTH_WITH_SIDE_PANEL = 1040;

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

const isCorner = (value: unknown): value is CompanionCorner =>
  value === "top-left" ||
  value === "top-right" ||
  value === "bottom-left" ||
  value === "bottom-right";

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
    }
  | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const corner = "corner" in input ? input.corner : undefined;
  if (!isCorner(corner)) return undefined;
  const scale = "scale" in input ? input.scale : undefined;
  return {
    width: sizeOf("width" in input ? input.width : undefined, MAX_WIDTH_WITH_SIDE_PANEL),
    height: sizeOf("height" in input ? input.height : undefined, MAX_HEIGHT),
    corner,
    ...(typeof scale === "number" && Number.isFinite(scale) && scale >= 0.25 && scale <= 8
      ? { scale }
      : {}),
  };
}

const MAX_WORKSPACES = 50;
const MAX_NAME = 120;

const plainText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  ![...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/**
 * The workspaces list as the page sent it, for a native menu: at most 50, each with a short id and
 * name and no control characters, and a current one only when it is listed. `undefined` when it
 * isn't one.
 */
export function readWorkspaces(input: unknown): CompanionWorkspaces | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const list = "workspaces" in input ? input.workspaces : undefined;
  if (!Array.isArray(list)) return undefined;
  const workspaces = namedEntries(list);
  const sent = "focuses" in input ? input.focuses : undefined;
  const focuses = Array.isArray(sent) ? namedEntries(sent) : [];
  const current = "current" in input ? input.current : undefined;
  return {
    workspaces,
    ...(focuses.length === 0 ? {} : { focuses }),
    current:
      current === COMPANION_ALL_WORKSPACES ||
      (typeof current === "string" &&
        [...workspaces, ...focuses].some((each) => each.id === current))
        ? current
        : undefined,
  };
}

const namedEntries = (list: readonly unknown[]): { id: string; name: string }[] =>
  list.slice(0, MAX_WORKSPACES).flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const id = "id" in entry ? entry.id : undefined;
    const name = "name" in entry ? entry.name : undefined;
    return plainText(id, MAX_NAME) && plainText(name, MAX_NAME) ? [{ id, name }] : [];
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

/** `current` resized to `width` × `height` with `corner` held still, kept inside `area`. */
export function fitBox(
  current: Box,
  size: { readonly width: number; readonly height: number; readonly corner: CompanionCorner },
  area: Box,
): Box {
  const right = size.corner.endsWith("right");
  const bottom = size.corner.startsWith("bottom");
  return within(
    {
      x: right ? current.x + current.width - size.width : current.x,
      y: bottom ? current.y + current.height - size.height : current.y,
      width: size.width,
      height: size.height,
    },
    area,
  );
}

/** Where the companion first shows: the top-right of `area`, inset a little. */
export const startBox = (area: Box): Box => ({
  x: area.x + area.width - RESTING_SIZE - 16,
  y: area.y + 16,
  width: RESTING_SIZE,
  height: RESTING_SIZE,
});

/** The icon inside the companion window: its resting square, in the corner the window grows from. */
export const iconOf = (window: Box, corner: CompanionCorner): Box => ({
  x: corner.endsWith("right") ? window.x + window.width - RESTING_SIZE : window.x,
  y: corner.startsWith("bottom") ? window.y + window.height - RESTING_SIZE : window.y,
  width: RESTING_SIZE,
  height: RESTING_SIZE,
});

/** The corner of `area` that `box` sits nearest: where the icon goes, so the window grows inward. */
export const cornerIn = (box: Box, area: Box): CompanionCorner => {
  const right = box.x + box.width / 2 > area.x + area.width / 2;
  const bottom = box.y + box.height / 2 > area.y + area.height / 2;
  return `${bottom ? "bottom" : "top"}-${right ? "right" : "left"}`;
};
