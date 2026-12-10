import { readFileSync, writeFileSync } from "node:fs";

import { DEFAULT_HIDDEN_APPS } from "@gram/contracts";
import type { CompanionAwareness } from "@gram/contracts/desktop-bridge";

import { readAwareness } from "./awareness.ts";

/** What the shell holds until the person changes anything: ambient on, ask, password managers. */
export const AWARENESS_DEFAULTS: CompanionAwareness = {
  ambient: true,
  look: "ask",
  hidden: DEFAULT_HIDDEN_APPS,
};

/** The settings the shell kept, or the defaults when there are none it can read. */
export const readHeldAwareness = (path: string): CompanionAwareness => {
  try {
    return readAwareness(JSON.parse(readFileSync(path, "utf8"))) ?? AWARENESS_DEFAULTS;
  } catch {
    return AWARENESS_DEFAULTS;
  }
};

export const writeHeldAwareness = (path: string, settings: CompanionAwareness): void => {
  try {
    writeFileSync(path, JSON.stringify(settings), { mode: 0o600 });
  } catch {
    return;
  }
};

const STRICTNESS = { off: 2, ask: 1, allow: 0 } as const;

const folded = (entry: string) => entry.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * What `next` would loosen of `held`, in words for a confirmation the shell draws itself, or
 * `undefined` when it loosens nothing: looks asked less often, or entries gone from the hidden
 * list. Ambient context isn't held to this, as the server applies it to every message.
 */
export const loosening = (
  held: CompanionAwareness,
  next: CompanionAwareness,
): string | undefined => {
  const kept = new Set(next.hidden.map(folded));
  const dropped = held.hidden.filter((entry) => folded(entry) !== "" && !kept.has(folded(entry)));
  const lines = [
    ...(STRICTNESS[next.look] < STRICTNESS[held.look]
      ? [
          next.look === "allow"
            ? "Look at this takes a picture without asking first."
            : "Look at this is turned on, asking once in each thread.",
        ]
      : []),
    ...(dropped.length === 0
      ? []
      : [`Pictures and titles of ${dropped.slice(0, 5).join(", ")} are no longer hidden.`]),
  ];
  return lines.length === 0 ? undefined : lines.join("\n");
};

/** The stricter of `a` and `b`: the stricter look mode and both hidden lists. */
export const strictest = (a: CompanionAwareness, b: CompanionAwareness): CompanionAwareness => {
  const seen = new Set(a.hidden.map(folded));
  return {
    ambient: b.ambient,
    look: STRICTNESS[a.look] >= STRICTNESS[b.look] ? a.look : b.look,
    hidden: [...a.hidden, ...b.hidden.filter((entry) => !seen.has(folded(entry)))],
  };
};
