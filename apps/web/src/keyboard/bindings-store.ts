import { create } from "zustand";

/** Shortcut id → keys (`mod+shift+k`), or `null` to disable the shortcut. */
export type BindingOverrides = Readonly<Record<string, string | null>>;

interface KeybindingsSnapshot {
  path: string;
  bindings: BindingOverrides;
  problems: readonly string[];
}

interface BindingsState {
  path: string | undefined;
  overrides: BindingOverrides;
  problems: readonly string[];
  apply(snapshot: KeybindingsSnapshot): void;
}

let onDevice: (() => BindingOverrides) | undefined;

/**
 * Lays the bindings this browser keeps itself over the server's from the next snapshot on, for an
 * app that keeps some on the device (`embed/device-voice.ts`). Absent, the server's stand alone.
 */
export const overlayDeviceBindings = (read: (() => BindingOverrides) | undefined): void => {
  onDevice = read;
};

/** The user's overrides, from `keybindings.json` or a signed-in person's own, kept in step by the server. */
export const useBindingsStore = create<BindingsState>()((set) => ({
  path: undefined,
  overrides: {},
  problems: [],
  apply: ({ path, bindings, problems }) =>
    set({ path, overrides: { ...bindings, ...onDevice?.() }, problems }),
}));

/** The keys a shortcut answers to: the user's override, else its default; `undefined` when disabled. */
export function effectiveKeys(
  id: string,
  defaultKeys: string,
  overrides: BindingOverrides = useBindingsStore.getState().overrides,
): string | undefined {
  if (!Object.hasOwn(overrides, id)) return defaultKeys;
  return overrides[id] ?? undefined;
}
