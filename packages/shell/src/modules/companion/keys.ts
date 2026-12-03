import type {
  CompanionCommand,
  CompanionGlobalKeys,
  CompanionGlobalKeysResult,
} from "@gram/contracts/desktop-bridge";
import { app, globalShortcut } from "electron";

import { Channels } from "../../channels.ts";
import type { ShellIpc } from "../ipc.ts";
import {
  hyprlandEventSocket,
  readCompanionEvent,
  waylandHyprland,
  watchHyprlandEvents,
} from "./hyprland.ts";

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
