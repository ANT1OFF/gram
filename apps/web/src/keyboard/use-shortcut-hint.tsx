import { cn } from "@/lib/utils";

import { shortcutHint } from "./bindings";
import { useBindingsStore } from "./bindings-store";
import { KEY_CAP } from "./keys";

/** A shortcut's keys as shown to the user, following `keybindings.json`; "" when turned off. */
export function useShortcutHint(id: string): string {
  const overrides = useBindingsStore((s) => s.overrides);
  return shortcutHint(id, overrides);
}

/** `label (keys)`, or just `label` for a shortcut that's turned off. */
export const withHint = (label: string, hint: string): string =>
  hint ? `${label} (${hint})` : label;

export { KEY_CAP };

/**
 * A shortcut's keys as a `<kbd>`; nothing for a shortcut that's turned off. `cap` draws it as a key
 * cap, for a hint inside a button.
 */
export function ShortcutKbd({
  id,
  className,
  cap = false,
}: {
  id: string;
  className?: string;
  cap?: boolean;
}) {
  const hint = useShortcutHint(id);
  if (!hint) return null;
  return <kbd className={cn("font-mono text-caption", cap && KEY_CAP, className)}>{hint}</kbd>;
}
