import type {
  CompanionCommand,
  CompanionCorner,
  CompanionGlobalKeys,
  CompanionGlobalKeysResult,
  CompanionWorkspaces,
} from "@gram/contracts/desktop-bridge";
import { readFileSync, writeFileSync } from "node:fs";

import { app, globalShortcut, screen, type BrowserWindow, type WebContents } from "electron";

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
import { FOLLOW_MS, followPointer, type Point } from "./follow.ts";
import { latestOnly } from "./latest.ts";
import {
  activeAddress,
  areaFor,
  floatAppWindows,
  focusAddress,
  hyprlandEventSocket,
  hyprlandPlacer,
  hyprlandSocket,
  isMonitorChange,
  readCompanionEvent,
  watchHyprlandEvents,
} from "./hyprland.ts";

const DRAG_LIMIT_MS = 10_000;
const DRAG_STILL_MS = 3_000;
const MONITOR_SETTLE_MS = 1_000;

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
  let listening = false;
  let pending: CompanionCommand | undefined;
  let drag:
    | Promise<{ readonly stop: () => Promise<Box>; readonly area: Box } | undefined>
    | undefined;

  const log = deps.log ?? (() => undefined);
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
      known === undefined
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
      if (quitting) return;
      remember(false);
      tellClosed();
      deps.onChange?.(false);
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
    const area = known === undefined ? follow.area : known.area;
    known = { box: landed, area };
    corner = cornerIn(landed, area);
    remember(true);
  };
  ipc.on(Channels.companionWorkspaces, (event, input) => {
    const list = readWorkspaces(input);
    if (list !== undefined && own(event.sender)) deps.onWorkspaces?.(list);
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
