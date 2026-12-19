import {
  COMPANION_SETUP_KEYS,
  type CompanionSetupEntry,
  type CompanionSetupKey,
} from "@gram/contracts";
import { createJSONStorage } from "zustand/middleware";

const carried = new Map<string, string>();

const isSetupKey = (key: string): key is CompanionSetupKey =>
  (COMPANION_SETUP_KEYS as readonly string[]).includes(key);

/** Hands what this window keeps under `key` to the companion's other windows, once per change. */
export const shareSetup = (key: string, value: string): void => {
  if (!isSetupKey(key) || carried.get(key) === value) return;
  carried.set(key, value);
  window.gram?.companion?.shareSetup?.({ key, value });
};

/** Keeps what another window changed; whether it differed from what this window had. */
export const takeSetup = (entry: CompanionSetupEntry): boolean => {
  carried.set(entry.key, entry.value);
  if (globalThis.localStorage.getItem(entry.key) === entry.value) return false;
  globalThis.localStorage.setItem(entry.key, entry.value);
  return true;
};

/**
 * Local storage for the companion's setup, which also hands each change on: the companion's window
 * keeps its storage apart from the app's, so the desktop shell carries it across.
 */
export const setupStorage = <S>() =>
  createJSONStorage<S>(() => ({
    getItem: (key) => globalThis.localStorage.getItem(key),
    setItem: (key, value) => {
      globalThis.localStorage.setItem(key, value);
      shareSetup(key, value);
    },
    removeItem: (key) => globalThis.localStorage.removeItem(key),
  }));
