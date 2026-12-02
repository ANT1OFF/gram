import type {
  CompanionDndChoice,
  CompanionPointer,
  CompanionSurroundings,
  DesktopBridge,
} from "@gram/contracts/desktop-bridge";

import { Channels } from "../../channels.ts";
import type { PreloadIpc } from "../../preload.ts";

/** The renderer argument main gives the companion window, so its page knows to be only that. */
export const COMPANION_ARG = "--gram-companion";

/** The companion module's bridge half: companion mode in a small window of its own. */
export const companionPreload = (
  ipc: PreloadIpc,
  argv: readonly string[],
): Pick<DesktopBridge, "companion"> => ({
  companion: {
    isWindow: argv.includes(COMPANION_ARG),
    open: () => ipc.invoke(Channels.companionOpen),
    close: () => ipc.invoke(Channels.companionClose),
    fit: (size) => ipc.send(Channels.companionFit, { ...size, scale: globalThis.devicePixelRatio }),
    moveBy: (delta) => ipc.invoke(Channels.companionMoveBy, delta),
    placement: () => ipc.invoke(Channels.companionPlacement),
    dragStart: (grip) => ipc.send(Channels.companionDragStart, grip),
    dragEnd: () => ipc.send(Channels.companionDragEnd),
    onClosed: (callback) => ipc.subscribe<void>(Channels.companionClosed, () => callback()),
    showApp: (threadId) => ipc.invoke(Channels.companionShowApp, threadId),
    setWorkspaces: (list) => ipc.send(Channels.companionWorkspaces, list),
    onPickWorkspace: (callback) =>
      ipc.subscribe<string>(Channels.companionPickWorkspace, (workspaceId) => {
        if (typeof workspaceId === "string") callback(workspaceId);
      }),
    setAwareness: (settings) => ipc.send(Channels.companionAwareness, settings),
    focused: (request) => ipc.invoke(Channels.companionFocused, request),
    look: (request) => ipc.invoke(Channels.companionLook, request),
    onSurroundings: (callback) =>
      ipc.subscribe<CompanionSurroundings>(Channels.companionSurroundings, (surroundings) => {
        if (typeof surroundings === "object" && surroundings !== null) callback(surroundings);
      }),
    onPointer: (callback) =>
      ipc.subscribe<CompanionPointer>(Channels.companionPointer, (pointer) => {
        if (typeof pointer === "object" && pointer !== null) callback(pointer);
      }),
    passThrough: (on) => ipc.send(Channels.companionPassThrough, on === true),
    setQuiet: (quiet) => ipc.send(Channels.companionQuiet, quiet),
    onDoNotDisturb: (callback) =>
      ipc.subscribe<CompanionDndChoice>(Channels.companionDoNotDisturb, (choice) => {
        if (typeof choice === "string") callback(choice);
      }),
    onOpenThread: (callback) =>
      ipc.subscribe<string>(Channels.companionOpenThread, (threadId) => {
        if (typeof threadId === "string") callback(threadId);
      }),
  },
});
