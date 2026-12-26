import type { KeybindingOverrides, KeybindingsState } from "@gram/contracts";

/** `keybindings.*`: the user's shortcut overrides in `keybindings.json`. */
export interface KeybindingsApi {
  getKeybindings(): Promise<KeybindingsState>;
  /** Replaces every override, in `keybindings.json` or as the signed-in person's own. */
  setKeybindings(bindings: KeybindingOverrides): Promise<KeybindingsState>;
}
