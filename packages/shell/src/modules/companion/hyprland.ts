import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { isCompanionCommand, type CompanionCommand } from "@gram/contracts/desktop-bridge";

import { overlaps } from "./aside.ts";
import type { Box } from "./geometry.ts";

const TIMEOUT_MS = 1500;

/** Hyprland's request socket for this session, when the app runs under Hyprland. */
export const hyprlandSocket = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined => {
  const signature = env["HYPRLAND_INSTANCE_SIGNATURE"];
  const runtime = env["XDG_RUNTIME_DIR"];
  return signature && runtime ? join(runtime, "hypr", signature, ".socket.sock") : undefined;
};

/** Hyprland's event socket for this session, next to its request socket. */
export const hyprlandEventSocket = (requestSocket: string): string =>
  join(dirname(requestSocket), ".socket2.sock");

/** The monitor events after which a window may have lost its monitor. */
export const isMonitorChange = (line: string): boolean =>
  /^monitor(added|removed)(v2)?>>/.test(line);

/** The prefix of the custom event a Hyprland bind sends the companion: `event, gram-companion:summon`. */
export const COMPANION_EVENT = "gram-companion:";

/**
 * The companion command in a line of Hyprland's event socket, from a bind's `event` dispatcher
 * (`custom>>gram-companion:summon`), or `undefined` for any other line.
 */
export function readCompanionEvent(line: string): CompanionCommand | undefined {
  const prefix = `custom>>${COMPANION_EVENT}`;
  if (!line.startsWith(prefix)) return undefined;
  const command = line.slice(prefix.length).trim();
  return isCompanionCommand(command) ? command : undefined;
}

/** The address of the window that has the keyboard now, or `undefined` for none. */
export function readActiveAddress(json: string): string | undefined {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" &&
      value !== null &&
      "address" in value &&
      typeof value.address === "string" &&
      /^0x[0-9a-f]+$/i.test(value.address)
      ? value.address
      : undefined;
  } catch {
    return undefined;
  }
}

const dispatchFocus = (address: string): string =>
  `dispatch hl.dsp.focus({ window = "address:${address}" })`;

/** Gives the keyboard to the window at `address`; `false` when Hyprland didn't. */
export async function focusAddress(socket: string, address: string): Promise<boolean> {
  return dispatched(await hyprlandRequest(socket, dispatchFocus(address)));
}

/** The address of the window that has the keyboard now. */
export async function activeAddress(socket: string): Promise<string | undefined> {
  return readActiveAddress(await hyprlandRequest(socket, "j/activewindow"));
}

/**
 * Calls `onLine` with each line Hyprland writes to its event socket until the returned stop is
 * called, connecting again after `retryMs` when the socket closes.
 */
export function watchHyprlandEvents(
  socket: string,
  onLine: (line: string) => void,
  retryMs = 2000,
): () => void {
  let stopped = false;
  let client: Socket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    if (stopped) return;
    let rest = "";
    const next = connect(socket);
    client = next;
    next.on("data", (chunk: Buffer | string) => {
      const lines = (rest + String(chunk)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line !== "") onLine(line);
    });
    next.on("error", () => undefined);
    next.on("close", () => {
      if (stopped || client !== next) return;
      timer = setTimeout(start, retryMs);
    });
  };
  start();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    client?.destroy();
  };
}

/** One request to Hyprland's socket, answered or refused within `TIMEOUT_MS`. */
export function hyprlandRequest(socket: string, command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const client = connect(socket);
    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error("hyprland: no answer"));
    }, TIMEOUT_MS);
    client.on("connect", () => client.end(command));
    client.on("data", (chunk: Buffer | string) =>
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk),
    );
    client.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    client.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

interface HyprClient {
  readonly address: string;
  readonly pid: number;
  readonly title: string;
  readonly at: readonly [number, number];
  readonly size: readonly [number, number];
  readonly floating?: boolean;
  readonly mapped?: boolean;
  readonly pinned?: boolean;
  readonly visible?: boolean;
  readonly monitor?: number;
}

const isNumberPair = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number");

/** The clients Hyprland lists, as far as placing a window needs them. */
export function readClients(json: string): readonly HyprClient[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const address = "address" in entry ? entry.address : undefined;
    const pid = "pid" in entry ? entry.pid : undefined;
    const title = "title" in entry ? entry.title : undefined;
    const at = "at" in entry ? entry.at : undefined;
    const size = "size" in entry ? entry.size : undefined;
    const floating = "floating" in entry ? entry.floating : undefined;
    const mapped = "mapped" in entry ? entry.mapped : undefined;
    const pinned = "pinned" in entry ? entry.pinned : undefined;
    const visible = "visible" in entry ? entry.visible : undefined;
    const monitor = "monitor" in entry ? entry.monitor : undefined;
    return typeof address === "string" &&
      typeof pid === "number" &&
      typeof title === "string" &&
      isNumberPair(at) &&
      isNumberPair(size)
      ? [
          {
            address,
            pid,
            title,
            at,
            size,
            ...(typeof floating === "boolean" ? { floating } : {}),
            ...(typeof mapped === "boolean" ? { mapped } : {}),
            ...(typeof pinned === "boolean" ? { pinned } : {}),
            ...(typeof visible === "boolean" ? { visible } : {}),
            ...(typeof monitor === "number" ? { monitor } : {}),
          },
        ]
      : [];
  });
}

export const boxOf = (client: {
  readonly at: readonly [number, number];
  readonly size: readonly [number, number];
}): Box => ({
  x: client.at[0],
  y: client.at[1],
  width: client.size[0],
  height: client.size[1],
});

/**
 * Hyprland stacks pinned windows over ordinary floats, but another pin can cover the icon.
 * Within that layer, j/clients lists the top window last. Only lift our own mapped window
 * when covered, without moving focus or changing the other window's pin.
 */
export function raiseIfCovered(
  clients: readonly HyprClient[],
  pid: number,
  title: string,
): string | undefined {
  const index = clients.findIndex((each) => each.pid === pid && each.title === title);
  const own = clients[index];
  if (!own?.pinned || !own.mapped || !own.visible || !/^0x[0-9a-f]+$/i.test(own.address))
    return undefined;
  const covered = clients.some(
    (other, i) =>
      i > index &&
      other.pinned &&
      other.mapped &&
      other.visible &&
      overlaps(boxOf(own), boxOf(other)),
  );
  return covered ? dispatchToTop(own.address) : undefined;
}

const dispatchToTop = (address: string): string =>
  `dispatch hl.dsp.window.alter_zorder({ mode = "top", window = "address:${address}" })`;

/**
 * A native prompt of this process that another of its windows covers. Hyprland lifts a floating
 * window when it takes focus, a prompt's parent too, and leaves the prompt under it: the parent
 * then shows but takes no input until the prompt, now out of sight, is answered. Returns the
 * dispatch that lifts the prompt back on top without moving focus, or `undefined` when nothing of
 * ours covers it. Within a layer, j/clients lists the top window last.
 */
export function liftPrompt(
  clients: readonly HyprClient[],
  pid: number,
  title: string,
): string | undefined {
  const index = clients.findIndex(
    (each) => each.pid === pid && each.title === title && each.mapped !== false,
  );
  const prompt = clients[index];
  if (prompt === undefined || !/^0x[0-9a-f]+$/i.test(prompt.address)) return undefined;
  const covered = clients.some(
    (other, i) =>
      i > index &&
      other.pid === pid &&
      other.pinned !== true &&
      other.mapped !== false &&
      other.visible !== false &&
      overlaps(boxOf(prompt), boxOf(other)),
  );
  return covered ? dispatchToTop(prompt.address) : undefined;
}

/** How often a waiting prompt is checked for being covered. */
export const PROMPT_CHECK_MS = 200;

/**
 * While the native prompt titled `title` waits, lifts it back on top whenever another window of
 * ours covers it, so a click on its parent, or on the companion and back, never leaves the app
 * showing but stuck behind a prompt no one can see. Hyprland focuses a window as the pointer
 * enters it and lifts it on the click that follows, with nothing for the app to hear, so this
 * checks every `everyMs` until stopped. Only with Hyprland's request `socket`; elsewhere the window
 * manager keeps a prompt over its parent. Returns the stop.
 */
export function keepPromptAbove(
  title: string,
  socket: string | undefined,
  request: (socket: string, command: string) => Promise<string> = hyprlandRequest,
  pid: number = process.pid,
  everyMs: number = PROMPT_CHECK_MS,
): () => void {
  if (socket === undefined) return () => undefined;
  let busy = false;
  const lift = () => {
    if (busy) return;
    busy = true;
    void request(socket, "j/clients")
      .then((json) => {
        const command = liftPrompt(readClients(json), pid, title);
        return command === undefined ? undefined : request(socket, command);
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };
  const timer = setInterval(lift, everyMs);
  return () => clearInterval(timer);
}

const isQuad = (value: unknown): value is readonly [number, number, number, number] =>
  Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === "number");

/** A monitor as placing a window needs it: its work area in layout pixels and its scale. */
export interface Monitor {
  readonly area: Box;
  readonly scale: number;
}

/** Each monitor's work area in layout coordinates, less what bars reserve, and its scale. */
export function readMonitors(json: string): readonly Monitor[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const x = "x" in entry ? entry.x : undefined;
    const y = "y" in entry ? entry.y : undefined;
    const width = "width" in entry ? entry.width : undefined;
    const height = "height" in entry ? entry.height : undefined;
    const scale = "scale" in entry ? entry.scale : undefined;
    const reserved = "reserved" in entry ? entry.reserved : undefined;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number"
    ) {
      return [];
    }
    const factor = typeof scale === "number" && scale > 0 ? scale : 1;
    const [left, top, right, bottom] = isQuad(reserved) ? reserved : [0, 0, 0, 0];
    return [
      {
        area: {
          x: x + left,
          y: y + top,
          width: Math.round(width / factor) - left - right,
          height: Math.round(height / factor) - top - bottom,
        },
        scale: factor,
      },
    ];
  });
}

/** Each monitor's work area in layout coordinates: its box less what bars reserve. */
export const readWorkAreas = (json: string): readonly Box[] =>
  readMonitors(json).map((monitor) => monitor.area);

/**
 * The work area holding most of `box`, or, when it is on none (its monitor went away), the one
 * nearest it.
 */
export function areaFor(box: Box, areas: readonly Box[]): Box | undefined {
  let best: Box | undefined;
  let bestOverlap = 0;
  for (const area of areas) {
    const w = Math.min(box.x + box.width, area.x + area.width) - Math.max(box.x, area.x);
    const h = Math.min(box.y + box.height, area.y + area.height) - Math.max(box.y, area.y);
    const overlap = Math.max(0, w) * Math.max(0, h);
    if (overlap > bestOverlap) {
      best = area;
      bestOverlap = overlap;
    }
  }
  if (best !== undefined) return best;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  let nearest = Number.POSITIVE_INFINITY;
  for (const area of areas) {
    const dx = Math.max(area.x - x, 0, x - (area.x + area.width));
    const dy = Math.max(area.y - y, 0, y - (area.y + area.height));
    const distance = dx * dx + dy * dy;
    if (distance < nearest) {
      best = area;
      nearest = distance;
    }
  }
  return best;
}

/**
 * The app's own windows, other than the companion, once Hyprland shows at least one of them:
 * `undefined` while none is shown yet, else the addresses of those it tiles.
 */
export function tiledAppWindows(
  clients: readonly HyprClient[],
  pid: number,
  companionTitle: string,
): readonly string[] | undefined {
  const own = clients.filter(
    (each) => each.pid === pid && each.title !== companionTitle && each.mapped !== false,
  );
  if (own.length === 0) return undefined;
  return own.filter((each) => each.floating === false).map((each) => each.address);
}

/**
 * Floats the app's windows Hyprland tiled as they came back from companion mode, so full Gram
 * opens over the person's layout and never reflows their other windows. Waits up to `timeoutMs`
 * for a window to show.
 */
export async function floatAppWindows(
  socket: string,
  pid: number,
  companionTitle: string,
  timeoutMs = 2000,
): Promise<void> {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    const tiled = tiledAppWindows(
      readClients(await hyprlandRequest(socket, "j/clients")),
      pid,
      companionTitle,
    );
    if (tiled !== undefined) {
      for (const address of tiled)
        await hyprlandRequest(
          socket,
          `dispatch hl.dsp.window.float({ action = "toggle", window = "address:${address}" })`,
        );
      return;
    }
    await sleep(50);
  }
}

const dispatchMove = (address: string, box: Box): string =>
  `dispatch hl.dsp.window.move({ x = ${Math.round(box.x)}, y = ${Math.round(box.y)}, relative = false, window = "address:${address}" })`;

const dispatchResize = (address: string, box: Box): string =>
  `dispatch hl.dsp.window.resize({ x = ${Math.round(box.width)}, y = ${Math.round(box.height)}, relative = false, window = "address:${address}" })`;

/** Hyprland answers a dispatch it carried out with `ok`, and anything else with why it didn't. */
export const dispatched = (reply: string): boolean => reply.trim() === "ok";

/**
 * `commands` as one request, which Hyprland carries out in a single pass with no frame drawn
 * between them, so a window it resizes and then moves is never seen in between.
 */
export const batch = (commands: readonly string[]): string => `[[BATCH]]${commands.join(";")}`;

/** Whether Hyprland carried out every one of a batch's `count` dispatches. */
export const allDispatched = (reply: string, count: number): boolean => {
  const replies = reply.split("\n\n\n");
  return replies.length === count && replies.every(dispatched);
};

/**
 * What the companion's window must be on Hyprland, whatever window rules the person has: a bare
 * icon with no frame, shadow, blur, dim or animation, pinned over every workspace, that takes focus
 * only when clicked. Without these Hyprland draws a square around the round icon, and with
 * focus-follows-mouse the pointer passing over the icon hands it focus and takes it back, which
 * ends a press as it starts.
 */
export const COMPANION_PROPS: readonly (readonly [string, string])[] = [
  ["border_size", "0"],
  ["rounding", "0"],
  ["decorate", "0"],
  ["no_shadow", "1"],
  ["no_blur", "1"],
  ["no_dim", "1"],
  ["no_anim", "1"],
  ["focus_on_activate", "0"],
  ["no_follow_mouse", "1"],
];

/** The dispatches that give the window at `address` the companion's properties and pin it. */
export const companionDispatches = (address: string): readonly string[] => [
  ...COMPANION_PROPS.map(
    ([prop, value]) =>
      `dispatch hl.dsp.window.set_prop({ prop = "${prop}", value = "${value}", window = "address:${address}" })`,
  ),
  `dispatch hl.dsp.window.pin({ action = "enable", window = "address:${address}" })`,
];

const setSizeProp = (address: string, prop: string, width: number, height: number): string =>
  `dispatch hl.dsp.window.set_prop({ prop = "${prop}", value = "${Math.round(width)} ${Math.round(height)}", window = "address:${address}" })`;

/**
 * The dispatches that hold the window at `address` to `box`'s size, in layout pixels, once it has
 * that size. Electron's own lock can't: Chromium sends it in its own pixels, which differ from the
 * compositor's under a desktop text scale, and the window shrinks by that ratio. Hyprland fits a
 * window to new limits around its centre, so the limits only ever pin the size it already has.
 */
export const sizeLockDispatches = (address: string, box: Box): readonly string[] => [
  setSizeProp(address, "max_size", box.width, box.height),
  setSizeProp(address, "min_size", box.width, box.height),
];

/**
 * The dispatches that widen the window's limits to take both its size now and `box`'s, so a
 * resize to `box` can follow without Hyprland moving the window to fit them.
 */
export const sizeRoomDispatches = (
  address: string,
  now: readonly [number, number],
  box: Box,
): readonly string[] => [
  setSizeProp(address, "max_size", Math.max(now[0], box.width), Math.max(now[1], box.height)),
  setSizeProp(address, "min_size", Math.min(now[0], box.width), Math.min(now[1], box.height)),
];

/** Where the pointer is, in layout coordinates. */
export function readCursor(json: string): { readonly x: number; readonly y: number } | undefined {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null) return undefined;
  const x = "x" in value ? value.x : undefined;
  const y = "y" in value ? value.y : undefined;
  return typeof x === "number" && typeof y === "number" ? { x, y } : undefined;
}

const inside = (point: { readonly x: number; readonly y: number }, box: Box): boolean =>
  point.x >= box.x &&
  point.x < box.x + box.width &&
  point.y >= box.y &&
  point.y < box.y + box.height;

/**
 * Hyprland sends no pointer motion when it moves a window under a still pointer, so the page
 * would hit-test where the pointer was before the move and a click would miss what is under it.
 * Putting the cursor where it already is makes Hyprland send the motion; the pointer doesn't move.
 */
export async function resendPointer(socket: string, box: Box): Promise<void> {
  const cursor = readCursor(await hyprlandRequest(socket, "j/cursorpos"));
  if (cursor === undefined || !inside(cursor, box)) return;
  await hyprlandRequest(
    socket,
    `dispatch hl.dsp.cursor.move({ x = ${Math.round(cursor.x)}, y = ${Math.round(cursor.y)} })`,
  );
}

/**
 * Places a window under Hyprland, where a Wayland app can't place its own: finds the window by
 * the app's process and its title, reads where it is, and moves it. The window sizes itself.
 */
export function hyprlandPlacer(socket: string, pid: number, title: string) {
  const client = async (): Promise<HyprClient | undefined> =>
    readClients(await hyprlandRequest(socket, "j/clients")).find(
      (each) => each.pid === pid && each.title === title,
    );
  return {
    async bounds(): Promise<Box | undefined> {
      const found = await client();
      return found === undefined
        ? undefined
        : { x: found.at[0], y: found.at[1], width: found.size[0], height: found.size[1] };
    },
    async areas(): Promise<readonly Box[]> {
      return readWorkAreas(await hyprlandRequest(socket, "j/monitors"));
    },
    /**
     * `false` when Hyprland lists the window on no monitor: a window whose monitor went away stays
     * so after the monitor comes back, and Hyprland neither scales nor reliably sizes it then.
     */
    async attached(): Promise<boolean> {
      const found = await client();
      return found === undefined || found.monitor === undefined || found.monitor >= 0;
    },
    /** The scale of the monitor holding most of `box`, 1 when none is known. */
    async scaleAt(box: Box): Promise<number> {
      const monitors = readMonitors(await hyprlandRequest(socket, "j/monitors"));
      const area = areaFor(
        box,
        monitors.map((monitor) => monitor.area),
      );
      return monitors.find((monitor) => monitor.area === area)?.scale ?? 1;
    },
    /**
     * Resolves once Hyprland has mapped the window, or after `timeoutMs` without it, and gives it
     * the companion's properties and holds its size then.
     */
    async mapped(timeoutMs = 4000): Promise<boolean> {
      for (let waited = 0; waited < timeoutMs; waited += 100) {
        const found = await client();
        if (found !== undefined) {
          const size = { x: 0, y: 0, width: found.size[0], height: found.size[1] };
          for (const command of [
            ...companionDispatches(found.address),
            ...sizeLockDispatches(found.address, size),
          ])
            await hyprlandRequest(socket, command);
          return true;
        }
        await sleep(100);
      }
      return false;
    },
    /**
     * Puts the window at `box` once Hyprland has taken the size the window just gave itself:
     * Hyprland places a floating window again when its size changes, so a move sent before that
     * is undone.
     */
    async moveTo(box: Box, resend = true): Promise<void> {
      for (let attempt = 0; attempt < 3; attempt++) {
        for (let waited = 0; waited < 600; waited += 30) {
          const found = await client();
          if (found === undefined) return;
          if (found.size[0] === box.width && found.size[1] === box.height) break;
          await sleep(30);
        }
        const found = await client();
        if (found === undefined) return;
        if (found.at[0] === box.x && found.at[1] === box.y) break;
        await hyprlandRequest(socket, dispatchMove(found.address, box));
        await sleep(30);
      }
      if (resend) await resendPointer(socket, box);
    },
    /**
     * Gives the window `box`'s size and place from the compositor's side, and holds it at that size
     * so pressing near its edge can't resize it. Hyprland resizes a floating window around its
     * centre, so the resize and the move that puts it back in place go as one batch. `false` when
     * the window is gone.
     */
    async resizeTo(box: Box, resend = true): Promise<boolean> {
      const found = await client();
      if (found === undefined) return false;
      if (found.size[0] !== box.width || found.size[1] !== box.height) {
        const commands = [
          ...sizeRoomDispatches(found.address, found.size, box),
          dispatchResize(found.address, box),
          dispatchMove(found.address, box),
          ...sizeLockDispatches(found.address, box),
        ];
        if (!allDispatched(await hyprlandRequest(socket, batch(commands)), commands.length))
          return false;
        for (let waited = 0; waited < 600; waited += 15) {
          const now = await client();
          if (now === undefined) return false;
          if (now.size[0] === box.width && now.size[1] === box.height) break;
          await sleep(15);
        }
      }
      const now = await client();
      if (now === undefined) return false;
      if (now.at[0] !== box.x || now.at[1] !== box.y)
        await hyprlandRequest(socket, dispatchMove(now.address, box));
      if (resend) await resendPointer(socket, box);
      return true;
    },
    /** The window's address, for giving it the keyboard; `undefined` while it isn't mapped. */
    async address(): Promise<string | undefined> {
      return (await client())?.address;
    },
    /** Where the pointer is now, in layout coordinates. */
    async cursor(): Promise<{ readonly x: number; readonly y: number } | undefined> {
      return readCursor(await hyprlandRequest(socket, "j/cursorpos"));
    },
    /**
     * A mover for the length of one drag: it finds the window once and then only sends moves,
     * with no reads, size waits or pointer resends in between.
     */
    async dragMover(): Promise<((box: Box) => Promise<void>) | undefined> {
      const found = await client();
      if (found === undefined) return undefined;
      return async (box) => {
        if (!dispatched(await hyprlandRequest(socket, dispatchMove(found.address, box))))
          throw new Error("hyprland: companion move refused");
      };
    },
  };
}

/** The Hyprland request socket on a Linux Wayland session, if one answers there. */
export const waylandHyprland = (): string | undefined =>
  process.platform === "linux" && process.env["XDG_SESSION_TYPE"] === "wayland"
    ? hyprlandSocket()
    : undefined;
