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
 * The companion's keys that answer from any app. The app's pages set which keys from the keyboard
 * settings; this process holds them only while the companion is open, as `companionOpen` reports,
 * so closing it from its tray with no app window left still lets the keys go, and a person who
 * never opens it loses no key to it (AltGr is Control+Alt on Windows, and Control+Option+Space
 * switches input sources on macOS). Wayland gives apps no global keys, so there the person binds
 * `gram --companion=…` or a Hyprland `event` in their compositor instead, and this answers
 * `unsupported`.
 */
export function installCompanionGlobalKeys(
  ipc: ShellIpc,
  onCommand: (command: CompanionCommand) => void,
  log: (message: string, error?: unknown) => void = () => undefined,
) {
  const supported = !(
    process.platform === "linux" && process.env["XDG_SESSION_TYPE"] === "wayland"
  );
  let chosen: CompanionGlobalKeys | undefined;
  let open = false;
  let held: string[] = [];
  const release = () => {
    for (const accelerator of held) globalShortcut.unregister(accelerator);
    held = [];
  };
  const hold = async (): Promise<(keyof CompanionGlobalKeys)[]> => {
    if (!supported) return [];
    if (!open || chosen === undefined) {
      release();
      return [];
    }
    await app.whenReady();
    release();
    const keys = chosen;
    if (!open || keys === undefined) return [];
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
    return failed;
  };
  ipc.handle(Channels.companionGlobalKeys, async (input): Promise<CompanionGlobalKeysResult> => {
    if (!supported) return { kind: "unsupported" };
    chosen = readGlobalKeys(input);
    return { kind: "registered", failed: await hold() };
  });
  app.on("will-quit", release);
  return {
    /** The companion opened or closed: hold its keys while it is open, and only then. */
    companionOpen: (value: boolean) => {
      if (value === open) return;
      open = value;
      void hold().then((failed) => {
        if (failed.length > 0)
          log(`companion: global keys another app holds: ${failed.join(", ")}`);
      });
    },
  };
}
