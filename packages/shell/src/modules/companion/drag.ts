import { FOLLOW_MS, followPointer, type Point } from "./follow.ts";
import { iconOf, within, type Box, type readGrip } from "./geometry.ts";
import { areaFor } from "./hyprland.ts";

const DRAG_LIMIT_MS = 10_000;
const DRAG_STILL_MS = 3_000;

export interface PageScale {
  readonly ratio: number | undefined;
  readonly zoom: number;
}

export interface DragPlacer {
  cursor(): Promise<Point | undefined>;
  dragMover(): Promise<((box: Box) => Promise<void>) | undefined>;
  bounds(): Promise<Box | undefined>;
  areas(): Promise<readonly Box[]>;
  perCssPixel(at: Box, page: PageScale): Promise<number>;
}

/** Release can arrive before setup finishes. Capture it now, then land in placement order. */
export function createDrag(
  owner: DragPlacer,
  grip: NonNullable<ReturnType<typeof readGrip>>,
  zoom: number,
  pressedAt: Promise<Point | undefined> | undefined,
  log: (message: string, error?: unknown) => void,
  onEnd: () => void,
) {
  const page = { ratio: grip.scale, zoom };
  let stopped: "drop" | "cancel" | undefined;
  const ended = Promise.withResolvers<{ release: Promise<Point | undefined> }>();
  let follow: ReturnType<typeof followPointer> | undefined;
  const limit = setTimeout(() => session.end(false), DRAG_LIMIT_MS);
  const session = {
    run: async (restingSide: number) => {
      const [box, areas, move, press] = await Promise.all([
        owner.bounds(),
        owner.areas(),
        owner.dragMover(),
        pressedAt,
      ]);
      if (box === undefined || move === undefined) return;
      const area = areaFor(box, areas);
      if (area === undefined) return;
      const scale = await owner.perCssPixel(box, page);
      if (stopped === "cancel") return;
      const icon = grip.corner === undefined ? box : iconOf(box, grip.corner, restingSide);
      const estimated = { x: icon.x + grip.x * scale, y: icon.y + grip.y * scale };
      // A CSS press can lose a fraction of a pixel at each edge of a resized hint.
      // Prefer the native sample only within rounding distance: on a fast start
      // the compositor may already be reporting motion by the time it answers.
      const tolerance = Math.ceil(scale);
      const start =
        press !== undefined &&
        Math.abs(press.x - estimated.x) <= tolerance &&
        Math.abs(press.y - estimated.y) <= tolerance
          ? press
          : estimated;
      follow = followPointer(box, start, {
        cursor: owner.cursor,
        move,
        // At a display seam, the grabbed point can cross before the window centre.
        clamp: (target, pointer) =>
          within(target, areaFor({ ...pointer, width: 1, height: 1 }, areas) ?? area),
        onError: (error) => log("companion: drag", error),
        still: {
          ticks: Math.round(DRAG_STILL_MS / FOLLOW_MS),
          onStill: () => session.end(false),
        },
        every: (ms, tick) => {
          const timer = setInterval(tick, ms);
          return () => clearInterval(timer);
        },
      });
      if (!stopped) follow.tick();
      const { release } = await ended.promise;
      const landed = await follow.stop(release);
      return { box: landed, area: areaFor(landed, areas) ?? area };
    },
    tick: () => follow?.tick(),
    held: () => {
      follow?.held();
      limit.refresh();
    },
    end: (drop: boolean) => {
      if (stopped) return;
      stopped = drop ? "drop" : "cancel";
      onEnd();
      clearTimeout(limit);
      const release = drop ? owner.cursor().catch(() => undefined) : Promise.resolve(undefined);
      ended.resolve({ release });
    },
  };
  return session;
}
