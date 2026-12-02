import type {
  CompanionAwareness,
  CompanionCommand,
  CompanionCorner,
  CompanionDndChoice,
  CompanionGlobalKeys,
  CompanionGlobalKeysResult,
  CompanionLook,
  CompanionQuiet,
  CompanionWorkspaces,
} from "@gram/contracts/desktop-bridge";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  app,
  dialog,
  globalShortcut,
  powerMonitor,
  screen,
  type BrowserWindow,
  type WebContents,
} from "electron";

import { Channels } from "../../channels.ts";
import { appWindows, markCompanionWindow } from "../../electron/decision-windows.ts";
import type { ShellIpc } from "../ipc.ts";
import {
  cornerIn,
  fitBox,
  readFit,
  readPoint,
  readStep,
  readWorkspaces,
  RESTING_SIZE,
  startBox,
  within,
  type Box,
} from "./geometry.ts";
import { watchAmbient } from "./ambient.ts";
import { overlaps, stepAside } from "./aside.ts";
import { FOLLOW_MS, followPointer, type Point } from "./follow.ts";
import { latestOnly } from "./latest.ts";
import { hyprlandAwareness, readAwareness, readLookRequest } from "./awareness.ts";
import {
  loosening,
  readHeldAwareness,
  strictest,
  writeHeldAwareness,
} from "./awareness-settings.ts";
import { gestureGate } from "./gesture.ts";
import { macAwareness } from "./awareness-mac.ts";
import {
  activeAddress,
  areaFor,
  floatAppWindows,
  focusAddress,
  hyprlandEventSocket,
  hyprlandPlacer,
  hyprlandRequest,
  hyprlandSocket,
  isMonitorChange,
  readClients,
  readCompanionEvent,
  watchHyprlandEvents,
} from "./hyprland.ts";
import {
  idleSinceOf,
  isDndChoice,
  readQuiet,
  steadyIdle,
  type ActiveWindow,
} from "./surroundings.ts";
import { waylandSocket, watchWaylandIdle } from "./wayland-idle.ts";

const DRAG_LIMIT_MS = 10_000;
const DRAG_STILL_MS = 3_000;
const MONITOR_SETTLE_MS = 1_000;
/** Idle this long is away. */
export const AWAY_AFTER_MS = 10 * 60_000;
const IDLE_POLL_MS = 5_000;

/** `AWAY_AFTER_MS`, or a shorter wait `GRAM_COMPANION_AWAY_MS` sets for a test run, 1 s at least. */
export const awayAfterMs = (env: Readonly<Record<string, string | undefined>>): number => {
  const asked = Number(env["GRAM_COMPANION_AWAY_MS"]);
  return Number.isInteger(asked) && asked >= 1000 ? asked : AWAY_AFTER_MS;
};

export interface CompanionDeps {
  /** A frameless, transparent window at `bounds` loading the companion page; not yet shown. */
  readonly create: (bounds: Box) => BrowserWindow;
  /** Where the companion's resting place is kept across launches. */
  readonly storePath: string;
  /** The window's title, which the window manager finds it by. */
  readonly title: string;
  /** Opens the app's window when the companion asks for it and there is none. */
  readonly openAppWindow?: () => void;
  /**
   * Brings the app forward when the companion runs in a process of its own, where the app's
   * windows are another process's; absent, the app's windows here are shown.
   */
  readonly showApp?: (threadId?: string) => void;
  /** Told when the companion window opens or closes, as a tray icon follows it. */
  readonly onChange?: (open: boolean) => void;
  /** Told the workspaces the companion's page can talk to, and the current one, for the tray. */
  readonly onWorkspaces?: (list: CompanionWorkspaces) => void;
  /** Told the companion's quiet, as the tray's Do not disturb menu shows it. */
  readonly onQuiet?: (quiet: CompanionQuiet) => void;
  readonly log?: (message: string, error?: unknown) => void;
}

interface Placer {
  mapped(): Promise<unknown>;
  cursor(): Promise<Point | undefined>;
  dragMover(): Promise<((box: Box) => Promise<void>) | undefined>;
  bounds(): Promise<Box | undefined>;
  areas(): Promise<readonly Box[]>;
  attached(): Promise<boolean>;
  set(box: Box): Promise<void>;
  perCssPixel(at: Box, page: PageScale): Promise<number>;
  focus(): Promise<void>;
  giveBack(): Promise<void>;
}

interface PageScale {
  readonly ratio: number | undefined;
  readonly zoom: number;
}

const electronPlacer = (win: BrowserWindow): Placer => ({
  mapped: () => Promise.resolve(true),
  cursor: () => Promise.resolve(screen.getCursorScreenPoint()),
  dragMover: () =>
    Promise.resolve((box: Box) => {
      if (!win.isDestroyed()) win.setPosition(box.x, box.y);
      return Promise.resolve();
    }),
  bounds: () => Promise.resolve(win.isDestroyed() ? undefined : win.getBounds()),
  areas: () => Promise.resolve(screen.getAllDisplays().map((display) => display.workArea)),
  attached: () => Promise.resolve(true),
  set: (box) => {
    if (!win.isDestroyed()) win.setBounds(box);
    return Promise.resolve();
  },
  perCssPixel: (_at, page) => Promise.resolve(page.zoom),
  focus: () => {
    if (win.isDestroyed()) return Promise.resolve();
    win.show();
    win.focus();
    return Promise.resolve();
  },
  giveBack: () => {
    if (!win.isDestroyed()) win.blur();
    return Promise.resolve();
  },
});

const waylandHyprland = (): string | undefined =>
  process.platform === "linux" && process.env["XDG_SESSION_TYPE"] === "wayland"
    ? hyprlandSocket()
    : undefined;

const compositorOrElectronPlacer = (
  win: BrowserWindow,
  title: string,
  pressed: () => boolean,
): Placer => {
  const socket = waylandHyprland();
  if (socket === undefined) return electronPlacer(win);
  const hyprland = hyprlandPlacer(socket, process.pid, title);
  const fallback = electronPlacer(win);
  let before: string | undefined;
  return {
    focus: async () => {
      const own = await hyprland.address();
      if (own === undefined) return fallback.focus();
      const active = await activeAddress(socket);
      if (active !== own) before = active;
      if (!win.isDestroyed()) win.show();
      if (!(await focusAddress(socket, own))) await fallback.focus();
    },
    giveBack: async () => {
      const to = before;
      before = undefined;
      if (to === undefined || !(await focusAddress(socket, to))) await fallback.giveBack();
    },
    mapped: async () => {
      const mapped = await hyprland.mapped();
      if (mapped && !win.isDestroyed()) win.setResizable(true);
      return mapped;
    },
    cursor: async () => (await hyprland.cursor()) ?? fallback.cursor(),
    dragMover: async () => (await hyprland.dragMover()) ?? fallback.dragMover(),
    bounds: async () => {
      const at = await hyprland.bounds();
      return at === undefined || win.isDestroyed() ? fallback.bounds() : at;
    },
    areas: async () => {
      const areas = await hyprland.areas();
      return areas.length > 0 ? areas : fallback.areas();
    },
    attached: () => hyprland.attached(),
    set: async (box) => {
      if (win.isDestroyed()) return;
      if (!(await hyprland.resizeTo(box, !pressed()))) {
        await fallback.set(box);
        await hyprland.moveTo(box, !pressed());
      }
    },
    perCssPixel: async (at, page) =>
      page.ratio === undefined ? page.zoom : page.ratio / (await hyprland.scaleAt(at)),
  };
};

type Awareness = Pick<ReturnType<typeof hyprlandAwareness>, "focused" | "look">;

const awarenessFor = (title: string): Awareness | undefined => {
  if (process.platform === "darwin") return macAwareness();
  const socket = waylandHyprland();
  return socket === undefined
    ? undefined
    : hyprlandAwareness({
        socket,
        isCompanion: (each) => each.pid === process.pid && each.title === title,
      });
};

interface Stored {
  readonly box: Box | undefined;
  readonly openAtLastQuit: boolean;
}

const readStored = (path: string): Stored => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    const point = readPoint(value);
    return {
      box:
        point === undefined ? undefined : { ...point, width: RESTING_SIZE, height: RESTING_SIZE },
      openAtLastQuit:
        typeof value === "object" && value !== null && "open" in value && value.open === true,
    };
  } catch {
    return { box: undefined, openAtLastQuit: false };
  }
};

/**
 * A fit the page asked for in its own CSS pixels, in the window's, at `perCssPixel` of the window's
 * pixels to one of the page's: a page zoom or a desktop text scale draws the page larger or smaller
 * than the size it measures, and a window sized from the CSS pixels alone would clip it.
 */
export const scaled = <T extends { readonly width: number; readonly height: number }>(
  size: T,
  perCssPixel: number,
): T =>
  Number.isFinite(perCssPixel) && perCssPixel > 0 && perCssPixel !== 1
    ? {
        ...size,
        width: Math.ceil(size.width * perCssPixel - 0.01),
        height: Math.ceil(size.height * perCssPixel - 0.01),
      }
    : size;

const tellClosed = () => {
  for (const each of appWindows()) {
    if (!each.webContents.isDestroyed()) each.webContents.send(Channels.companionClosed);
  }
};

const showApp = (companionTitle: string, openWindow: () => void, threadId?: string) => {
  const target = appWindows().find((each) => !each.isDestroyed());
  if (target === undefined) {
    openWindow();
    return;
  }
  const socket = waylandHyprland();
  if (!target.isVisible() && socket !== undefined) {
    const resizable = target.isResizable();
    target.setResizable(false);
    target.show();
    void floatAppWindows(socket, process.pid, companionTitle)
      .catch(() => undefined)
      .finally(() => {
        if (!target.isDestroyed()) target.setResizable(resizable);
      });
  } else target.show();
  if (target.isMinimized()) target.restore();
  target.focus();
  if (threadId !== undefined && !target.webContents.isDestroyed())
    target.webContents.send(Channels.companionOpenThread, threadId);
};

type IdleHandlers = { readonly onIdle: (since: number) => void; readonly onActive: () => void };

const polledIdle = (afterMs: number, handlers: IdleHandlers): (() => void) => {
  let since: number | undefined;
  const timer = setInterval(() => {
    const now = Date.now();
    const next = steadyIdle(
      since,
      idleSinceOf(powerMonitor.getSystemIdleTime() * 1000, now, afterMs),
      IDLE_POLL_MS * 2,
    );
    if (next === since) return;
    since = next;
    if (next === undefined) handlers.onActive();
    else handlers.onIdle(next);
  }, IDLE_POLL_MS);
  return () => clearInterval(timer);
};

const idleSource =
  (afterMs: number, log: (message: string, error?: unknown) => void) =>
  (handlers: IdleHandlers): (() => void) => {
    const socket =
      process.platform === "linux" && process.env["XDG_SESSION_TYPE"] === "wayland"
        ? waylandSocket()
        : undefined;
    if (socket === undefined) return polledIdle(afterMs, handlers);
    let fallback: (() => void) | undefined;
    const watch = watchWaylandIdle(socket, afterMs, {
      onIdle: () => handlers.onIdle(Date.now() - afterMs),
      onActive: handlers.onActive,
      onUnsupported: (why) => {
        log(`companion: idle from the system instead (${why})`);
        fallback = polledIdle(afterMs, handlers);
      },
    });
    return () => {
      watch.stop();
      fallback?.();
    };
  };

const boxOf = (client: {
  readonly at: readonly [number, number];
  readonly size: readonly [number, number];
}): Box => ({
  x: client.at[0],
  y: client.at[1],
  width: client.size[0],
  height: client.size[1],
});

const sameBox = (a: Box, b: Box): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * The companion as a window of its own beside the app's. `open` shows a small frameless,
 * transparent window holding the companion and leaves the app's windows as they are; closing it,
 * from the page, the tray or the window manager, tells the app's pages, while Gram quitting leaves
 * it to open again at the next launch (`reopen`). Only the companion window's own page may size or
 * move it, and every placement runs after the one before it.
 */
export function installCompanion(ipc: ShellIpc, deps: CompanionDeps) {
  let win: BrowserWindow | undefined;
  let placer: Placer | undefined;
  let corner: CompanionCorner = "top-right";
  let queue: Promise<unknown> = Promise.resolve();
  let known: { box: Box; area: Box } | undefined;
  let quitting = false;
  let replacing: BrowserWindow | undefined;
  let stopWatching: (() => void) | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let stopAmbient: (() => void) | undefined;
  let aside: { readonly home: Box; readonly from: string } | undefined;
  let lastLook: { readonly address: string; readonly box: Box } | undefined;
  let dragged: string | undefined;
  let listening = false;
  let pending: CompanionCommand | undefined;
  let drag:
    | Promise<{ readonly stop: () => Promise<Box>; readonly area: Box } | undefined>
    | undefined;

  const log = deps.log ?? (() => undefined);
  const gesture = gestureGate();
  const heldPath = join(dirname(deps.storePath), "companion-awareness.json");
  let settings: CompanionAwareness = readHeldAwareness(heldPath);
  let asking: CompanionAwareness | undefined;
  const live = () => win !== undefined && !win.isDestroyed();
  const own = (sender: WebContents) => live() && sender === win?.webContents;
  const serial = <T>(work: () => Promise<T>): Promise<T | undefined> => {
    const next = queue.then(work, work).catch((error: unknown) => {
      log("companion: placement", error);
      return undefined;
    });
    queue = next;
    return next;
  };

  const where = async (): Promise<{ box: Box; area: Box } | undefined> => {
    if (placer === undefined) return undefined;
    const box = await placer.bounds();
    if (box === undefined) return undefined;
    const area = areaFor(box, await placer.areas());
    if (area !== undefined) known = { box, area };
    return area === undefined ? undefined : { box, area };
  };

  const put = async (box: Box, area: Box) => {
    if (placer === undefined) return;
    await placer.set(box);
    known = { box, area };
  };

  const remember = (open: boolean) => {
    const rest =
      aside !== undefined
        ? aside.home
        : known === undefined
          ? readStored(deps.storePath).box
          : fitBox(known.box, { width: RESTING_SIZE, height: RESTING_SIZE, corner }, known.area);
    try {
      writeFileSync(
        deps.storePath,
        JSON.stringify(rest === undefined ? { open } : { x: rest.x, y: rest.y, open }),
      );
    } catch (error) {
      log("companion: remember", error);
    }
  };

  const place = (stored: Box | undefined) =>
    serial(async () => {
      if (placer === undefined) return;
      await placer.mapped();
      const areas = await placer.areas();
      const now = await placer.bounds();
      const target =
        stored !== undefined
          ? within(stored, areaFor(stored, areas) ?? stored)
          : now === undefined
            ? undefined
            : startBox(areaFor(now, areas) ?? now);
      if (target === undefined) return;
      const area = areaFor(target, areas) ?? target;
      corner = cornerIn(target, area);
      await put(target, area);
      remember(true);
    });

  const open = () => {
    if (win !== undefined && !win.isDestroyed()) {
      win.show();
      return;
    }
    const stored = readStored(deps.storePath).box;
    const created = deps.create(stored ?? startBox(screen.getPrimaryDisplay().workArea));
    win = created;
    placer = compositorOrElectronPlacer(created, deps.title, () => drag !== undefined);
    corner = "top-right";
    known = undefined;
    markCompanionWindow(created.webContents);
    created.webContents.on("before-input-event", (_event, input) => gesture.key(input));
    created.webContents.on("before-mouse-event", (_event, mouse) => gesture.mouse(mouse));
    listening = false;
    created.webContents.on("did-start-loading", () => {
      if (win === created) listening = false;
    });
    const socket = waylandHyprland();
    if (socket !== undefined && stopWatching === undefined)
      stopWatching = watchHyprlandEvents(hyprlandEventSocket(socket), (line) => {
        if (!isMonitorChange(line)) return;
        log(`companion: ${line.slice(0, line.indexOf(">>"))}`);
        if (settle !== undefined) clearTimeout(settle);
        settle = setTimeout(() => {
          settle = undefined;
          void reopenIfLost();
        }, MONITOR_SETTLE_MS);
      });
    created.once("ready-to-show", () => {
      if (created.isDestroyed()) return;
      created.showInactive();
      void place(stored);
      deps.onChange?.(true);
      stopAmbient?.();
      stopAmbient = startAmbient();
    });
    created.webContents.on("render-process-gone", () => {
      if (!created.isDestroyed()) created.close();
    });
    created.once("closed", () => {
      void endDrag();
      if (win === created) {
        win = undefined;
        placer = undefined;
      }
      if (replacing === created) {
        replacing = undefined;
        if (!quitting) open();
        return;
      }
      stopWatching?.();
      stopWatching = undefined;
      stopAmbient?.();
      stopAmbient = undefined;
      aside = undefined;
      if (quitting) return;
      remember(false);
      tellClosed();
      deps.onChange?.(false);
    });
  };

  const tellPage = (channel: string, value: unknown) => {
    if (live() && win !== undefined && !win.webContents.isDestroyed())
      win.webContents.send(channel, value);
  };

  const isSelf = (active: ActiveWindow) =>
    active.pid === process.pid && active.title === deps.title;

  const onActive = (socket: string, active: ActiveWindow | undefined) =>
    serial(async () => {
      if (drag !== undefined || placer === undefined || known === undefined) return;
      if (aside !== undefined) {
        const home = aside.home;
        const from = readClients(await hyprlandRequest(socket, "j/clients")).find(
          (each) => each.address === aside?.from,
        );
        if (from !== undefined && overlaps(boxOf(from), home)) return;
        aside = undefined;
        lastLook = undefined;
        await put(home, known.area);
        return;
      }
      const look =
        active !== undefined && active.floating && !isSelf(active)
          ? { address: active.address, box: active.box }
          : undefined;
      const before = lastLook;
      lastLook = look;
      if (look === undefined || before === undefined || before.address !== look.address) return;
      if (!sameBox(look.box, before.box)) {
        dragged = look.address;
        return;
      }
      if (dragged !== look.address) return;
      dragged = undefined;
      if (known.box.width !== RESTING_SIZE || known.box.height !== RESTING_SIZE) return;
      const to = stepAside(known.box, look.box, known.area);
      if (to === undefined) return;
      aside = { home: known.box, from: look.address };
      log("companion: stepping aside from a window dropped on it");
      await put(to, known.area);
    });

  const startAmbient = () => {
    const socket = waylandHyprland();
    return watchAmbient({
      ...(socket === undefined
        ? {}
        : {
            hyprland: {
              request: (command) => hyprlandRequest(socket, command),
              events: (onLine) => watchHyprlandEvents(hyprlandEventSocket(socket), onLine),
            },
          }),
      idle: idleSource(awayAfterMs(process.env), log),
      cursor: () => placer?.cursor() ?? Promise.resolve(undefined),
      icon: () =>
        live() && win?.isVisible() === true && known !== undefined ? known.box : undefined,
      isSelf,
      onSurroundings: (surroundings) => tellPage(Channels.companionSurroundings, surroundings),
      onPointer: (pointer) => tellPage(Channels.companionPointer, pointer),
      ...(socket === undefined ? {} : { onActive: (active) => void onActive(socket, active) }),
      log,
    });
  };

  const reopenIfLost = () =>
    serial(async () => {
      const old = win;
      if (old === undefined || old.isDestroyed() || placer === undefined || quitting) return;
      if (await placer.attached()) return;
      if ((await placer.areas()).length === 0) return;
      log("companion: its window lost its monitor; opening it again");
      replacing = old;
      old.destroy();
    });

  const close = async () => {
    if (!live()) {
      tellClosed();
      return;
    }
    await serial(where);
    win?.close();
  };

  app.on("before-quit", () => {
    if (quitting) return;
    quitting = true;
    if (live()) remember(true);
  });

  const toApp = (threadId?: string) =>
    deps.showApp === undefined
      ? showApp(deps.title, deps.openAppWindow ?? (() => undefined), threadId)
      : deps.showApp(threadId);
  ipc.handle(Channels.companionOpen, () => open());
  ipc.handle(Channels.companionShowApp, (threadId, event) => {
    if (!own(event.sender)) return;
    toApp(typeof threadId === "string" ? threadId : undefined);
  });
  ipc.handle(Channels.companionClose, () => close());
  ipc.handle(Channels.companionCommandPending, (_input, event) => {
    if (!own(event.sender)) return undefined;
    listening = true;
    const next = pending;
    pending = undefined;
    return next;
  });
  ipc.on(Channels.companionDismiss, (event) => {
    if (own(event.sender)) void serial(async () => placer?.giveBack());
  });

  const command = (next: CompanionCommand) => {
    const fresh = !live();
    if (fresh) open();
    const target = win;
    if (target === undefined) return;
    if (listening && !target.webContents.isDestroyed())
      target.webContents.send(Channels.companionCommand, next);
    else pending = next;
    if (next === "talk-stop") return;
    const focus = () =>
      void serial(async () => {
        if (placer !== undefined && win === target) await placer.focus();
      });
    if (fresh) target.once("ready-to-show", focus);
    else focus();
  };
  ipc.handle(Channels.companionPlacement, async (_input, event) => {
    if (!own(event.sender)) return corner;
    const at = await serial(where);
    if (at !== undefined) corner = cornerIn(at.box, at.area);
    return corner;
  });
  const fit = latestOnly<{
    readonly size: NonNullable<ReturnType<typeof readFit>>;
    readonly page: PageScale;
  }>(
    (run) => void serial(run),
    async ({ size, page }) => {
      if (placer !== undefined && !(await placer.attached())) {
        void reopenIfLost();
        return;
      }
      const at = await where();
      if (at === undefined || placer === undefined) return;
      const perCssPixel = await placer.perCssPixel(at.box, page);
      await put(fitBox(at.box, scaled(size, perCssPixel), at.area), at.area);
    },
  );
  ipc.on(Channels.companionFit, (event, input) => {
    const size = readFit(input);
    if (size === undefined || !own(event.sender)) return;
    corner = size.corner;
    fit({
      size,
      page: { ratio: size.scale, zoom: event.sender.getZoomFactor() },
    });
  });
  ipc.on(Channels.companionDragStart, (event, input) => {
    const grip = readPoint(input);
    if (grip === undefined || !own(event.sender) || drag !== undefined) return;
    const started = serial(async () => {
      const at = await where();
      if (at === undefined || placer === undefined) return undefined;
      const [mover, areas] = await Promise.all([placer.dragMover(), placer.areas()]);
      if (mover === undefined) return undefined;
      const follow = followPointer(
        at.box,
        { x: at.box.x + grip.x, y: at.box.y + grip.y },
        {
          cursor: () => placer?.cursor() ?? Promise.resolve(undefined),
          move: mover,
          clamp: (box) => within(box, areaFor(box, areas) ?? at.area),
          still: {
            ticks: Math.round(DRAG_STILL_MS / FOLLOW_MS),
            onStill: () => void endDrag(),
          },
          every: (ms, tick) => {
            const timer = setInterval(tick, ms);
            const limit = setTimeout(() => void endDrag(), DRAG_LIMIT_MS);
            return () => {
              clearInterval(timer);
              clearTimeout(limit);
            };
          },
        },
      );
      return { stop: follow.stop, area: at.area };
    });
    drag = started;
    void started.then((follow) => {
      if (follow === undefined && drag === started) drag = undefined;
    });
  });
  const endDrag = async () => {
    const started = drag;
    if (started === undefined) return;
    const follow = await started;
    drag = undefined;
    if (follow === undefined) return;
    const landed = await follow.stop();
    aside = undefined;
    lastLook = undefined;
    const area = known === undefined ? follow.area : known.area;
    known = { box: landed, area };
    corner = cornerIn(landed, area);
    remember(true);
  };
  ipc.on(Channels.companionWorkspaces, (event, input) => {
    const list = readWorkspaces(input);
    if (list !== undefined && own(event.sender)) deps.onWorkspaces?.(list);
  });
  const awareness = awarenessFor(deps.title);
  const hold = (next: CompanionAwareness) => {
    settings = next;
    writeHeldAwareness(heldPath, next);
  };
  const confirmLoosening = async (question: string) => {
    const options = {
      type: "question" as const,
      buttons: ["Change", "Keep as it was"],
      defaultId: 1,
      cancelId: 1,
      title: "Companion awareness",
      message: "Let the companion see more of your screen?",
      detail: question,
    };
    const shown =
      live() && win !== undefined
        ? dialog.showMessageBox(win, options)
        : dialog.showMessageBox(options);
    return (await shown).response === 0;
  };
  ipc.on(Channels.companionAwareness, (event, input) => {
    const next = readAwareness(input);
    if (next === undefined || !own(event.sender)) return;
    if (asking !== undefined) {
      asking = next;
      return;
    }
    const question = loosening(settings, next);
    if (question === undefined) return hold(next);
    const before = settings;
    hold(strictest(before, next));
    asking = next;
    void confirmLoosening(question)
      .catch(() => false)
      .then((yes) => {
        const latest = asking ?? next;
        asking = undefined;
        const asked = yes && loosening(next, latest) === undefined;
        hold(asked || loosening(before, latest) === undefined ? latest : strictest(before, latest));
      });
  });
  ipc.handle(Channels.companionFocused, async (input, event) => {
    const forLook =
      typeof input === "object" && input !== null && "forLook" in input && input.forLook === true;
    const allowed = settings.ambient || (forLook && settings.look !== "off");
    if (!own(event.sender) || awareness === undefined || !allowed) return undefined;
    return awareness.focused(settings.hidden).catch(() => {
      log("companion: couldn't read the focused window");
      return undefined;
    });
  });
  let looking = false;
  ipc.handle(Channels.companionLook, async (input, event): Promise<CompanionLook> => {
    const request = readLookRequest(input);
    if (request === undefined || !own(event.sender)) return { ok: false, reason: "failed" };
    if (awareness === undefined) return { ok: false, reason: "unsupported" };
    if (settings.look === "off") return { ok: false, reason: "off" };
    if (!gesture.take(request.trigger)) return { ok: false, reason: "unasked" };
    if (looking) return { ok: false, reason: "failed" };
    looking = true;
    try {
      return await awareness.look(settings.hidden, request.expect);
    } catch {
      log("companion: couldn't take a picture");
      return { ok: false, reason: "failed" };
    } finally {
      looking = false;
    }
  });
  ipc.on(Channels.companionPassThrough, (event, on) => {
    if (!own(event.sender) || win === undefined) return;
    if (on === true) win.setIgnoreMouseEvents(true, { forward: true });
    else win.setIgnoreMouseEvents(false);
  });
  ipc.on(Channels.companionQuiet, (event, input) => {
    const quiet = readQuiet(input);
    if (quiet !== undefined && own(event.sender)) deps.onQuiet?.(quiet);
  });
  ipc.on(Channels.companionDragEnd, (event) => {
    if (own(event.sender)) void endDrag();
  });
  ipc.handle(Channels.companionMoveBy, async (input, event) => {
    const step = readStep(input);
    if (step === undefined || !own(event.sender)) return;
    await serial(async () => {
      const at = await where();
      if (at === undefined) return;
      await put(
        within({ ...at.box, x: at.box.x + step.dx, y: at.box.y + step.dy }, at.area),
        at.area,
      );
    });
  });

  return {
    open,
    close,
    isOpen: live,
    /** A summon or push-to-talk key pressed outside Gram: shows and focuses the companion, and tells its page. */
    command,
    /** Hides the companion window when it shows, shows it (opening it if needed) when it doesn't. */
    toggleShown: () => {
      if (live() && win?.isVisible() === true) win.hide();
      else open();
    },
    /** Brings the app's window forward. */
    showApp: () => toApp(),
    /** Tells the companion's page the person picked `workspaceId` from the tray. */
    pickWorkspace: (workspaceId: string) => {
      if (live() && win !== undefined && !win.webContents.isDestroyed())
        win.webContents.send(Channels.companionPickWorkspace, workspaceId);
    },
    /** Tells the companion's page the person picked a do-not-disturb choice in the tray. */
    doNotDisturb: (choice: CompanionDndChoice) => {
      if (isDndChoice(choice)) tellPage(Channels.companionDoNotDisturb, choice);
    },
    /** Opens the companion again when it was open as Gram last quit. */
    reopen: () => {
      if (readStored(deps.storePath).openAtLastQuit) open();
    },
  };
}

/**
 * Hands `onCommand` each companion command a Hyprland bind sends (`event, gram-companion:summon`),
 * for as long as the app runs; nothing outside Hyprland. Returns the stop.
 */
export function watchCompanionKeys(onCommand: (command: CompanionCommand) => void): () => void {
  const socket = waylandHyprland();
  if (socket === undefined) return () => undefined;
  return watchHyprlandEvents(hyprlandEventSocket(socket), (line) => {
    const command = readCompanionEvent(line);
    if (command !== undefined) onCommand(command);
  });
}

const ACCELERATOR = /^[A-Za-z0-9+ ]{1,64}$/;

const readAccelerator = (value: unknown): string | undefined =>
  typeof value === "string" && ACCELERATOR.test(value) ? value : undefined;

const readGlobalKeys = (input: unknown): CompanionGlobalKeys | undefined => {
  if (typeof input !== "object" || input === null) return undefined;
  return {
    summon: "summon" in input ? readAccelerator(input.summon) : undefined,
    talk: "talk" in input ? readAccelerator(input.talk) : undefined,
  };
};

/**
 * The companion's keys that answer from any app, which the app's pages set from the keyboard
 * settings. Wayland gives apps no global keys, so there the person binds `gram --companion=…`
 * or a Hyprland `event` in their compositor instead, and this answers `unsupported`.
 */
export function installCompanionGlobalKeys(
  ipc: ShellIpc,
  onCommand: (command: CompanionCommand) => void,
  log: (message: string, error?: unknown) => void = () => undefined,
) {
  const supported = !(
    process.platform === "linux" && process.env["XDG_SESSION_TYPE"] === "wayland"
  );
  let held: string[] = [];
  const release = () => {
    for (const accelerator of held) globalShortcut.unregister(accelerator);
    held = [];
  };
  ipc.handle(Channels.companionGlobalKeys, async (input): Promise<CompanionGlobalKeysResult> => {
    if (!supported) return { kind: "unsupported" };
    const keys = readGlobalKeys(input);
    release();
    if (keys === undefined) return { kind: "registered", failed: [] };
    await app.whenReady();
    const failed: (keyof CompanionGlobalKeys)[] = [];
    const take = (name: keyof CompanionGlobalKeys, command: CompanionCommand) => {
      const accelerator = keys[name];
      if (accelerator === undefined || held.includes(accelerator)) return;
      try {
        if (globalShortcut.register(accelerator, () => onCommand(command))) held.push(accelerator);
        else failed.push(name);
      } catch (error) {
        log(`companion: global key ${name}`, error);
        failed.push(name);
      }
    };
    take("summon", "summon");
    take("talk", "talk");
    return { kind: "registered", failed };
  });
  app.on("will-quit", release);
}
