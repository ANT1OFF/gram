import type {
  CompanionCommand,
  CompanionDndChoice,
  CompanionGlobalKeysResult,
  CompanionPointer,
  CompanionSetupEntry,
  CompanionSurroundings,
  DesktopBridge,
} from "@gram/contracts/desktop-bridge";

import { Channels } from "../../channels.ts";
import type { PreloadIpc } from "../../preload.ts";
import { readSetupEntry } from "./setup-relay.ts";

const COMMANDS: Readonly<Record<CompanionCommand, true>> = {
  summon: true,
  talk: true,
  "talk-start": true,
  "talk-stop": true,
};

const isCompanionCommand = (value: unknown): value is CompanionCommand =>
  typeof value === "string" && Object.hasOwn(COMMANDS, value);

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
    dragStart: (grip) =>
      ipc.send(Channels.companionDragStart, { ...grip, scale: globalThis.devicePixelRatio }),
    dragHeld: () => ipc.send(Channels.companionDragHeld),
    dragEnd: (cancelled) => ipc.send(Channels.companionDragEnd, cancelled),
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
    onSurroundings: (callback) => {
      let told = false;
      const stop = ipc.subscribe<CompanionSurroundings>(
        Channels.companionSurroundings,
        (surroundings) => {
          if (typeof surroundings !== "object" || surroundings === null) return;
          told = true;
          callback(surroundings);
        },
      );
      void ipc
        .invoke<CompanionSurroundings | undefined>(Channels.companionSurroundingsNow)
        .then((surroundings) => {
          if (told || typeof surroundings !== "object" || surroundings === null) return;
          callback(surroundings);
        });
      return stop;
    },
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
    onCommand: (callback) => {
      const stop = ipc.subscribe<CompanionCommand>(Channels.companionCommand, (command) => {
        if (isCompanionCommand(command)) callback(command);
      });
      void ipc.invoke<unknown>(Channels.companionCommandPending).then((command) => {
        if (isCompanionCommand(command)) callback(command);
      });
      return stop;
    },
    dismiss: () => ipc.send(Channels.companionDismiss),
    setGlobalKeys: (keys) =>
      ipc.invoke<CompanionGlobalKeysResult>(Channels.companionGlobalKeys, keys),
    shareSetup: (entry) => ipc.send(Channels.companionSetup, entry),
    onSetup: (callback) =>
      ipc.subscribe<CompanionSetupEntry>(Channels.companionSetup, (input) => {
        const entry = readSetupEntry(input);
        if (entry !== undefined) callback(entry);
      }),
    latestSetup: () =>
      ipc
        .invoke<unknown>(Channels.companionSetupLatest)
        .then((list) =>
          Array.isArray(list) ? list.flatMap((each: unknown) => readSetupEntry(each) ?? []) : [],
        ),
    onOpenThread: (callback) =>
      ipc.subscribe<string>(Channels.companionOpenThread, (threadId) => {
        if (typeof threadId === "string") callback(threadId);
      }),
  },
});
