import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";

import { useBindingsStore, type BindingOverrides } from "./bindings-store";

/**
 * Saves the shortcuts, to `keybindings.json` or as a signed-in person's own, and takes the server's
 * answer into the bindings store, with why the last save failed. Settings → Keyboard and the Voice
 * page's key both save through it, so they edit the one set.
 */
export function useSaveBindings(): {
  save: (next: BindingOverrides) => Promise<void>;
  error: string | undefined;
} {
  const api = useApi();
  const [error, setError] = useState<string>();
  const save = async (next: BindingOverrides) => {
    setError(undefined);
    try {
      useBindingsStore.getState().apply(await api.setKeybindings(next));
    } catch (cause) {
      setError(`Couldn't save shortcuts: ${errorMessage(cause)}`);
    }
  };
  return { save, error };
}
