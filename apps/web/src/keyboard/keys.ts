export const isMac = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export interface Chord {
  mod: boolean;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  return: "enter",
  up: "arrowup",
  down: "arrowdown",
};

export function parseKeys(keys: string): Chord {
  const parts = keys.toLowerCase().split("+");
  const key = parts.pop()!;
  return {
    mod: parts.includes("mod"),
    ctrl: parts.includes("ctrl"),
    shift: parts.includes("shift"),
    alt: parts.includes("alt"),
    key: KEY_ALIASES[key] ?? key,
  };
}

const LONE_MODIFIERS: Readonly<Record<string, { readonly mac: string; readonly other: string }>> = {
  altright: { mac: "Right ⌥", other: "Right Alt" },
  altleft: { mac: "Left ⌥", other: "Left Alt" },
  metaright: { mac: "Right ⌘", other: "Right Win" },
  metaleft: { mac: "Left ⌘", other: "Left Win" },
  controlright: { mac: "Right ⌃", other: "Right Ctrl" },
  controlleft: { mac: "Left ⌃", other: "Left Ctrl" },
  shiftright: { mac: "Right ⇧", other: "Right Shift" },
  shiftleft: { mac: "Left ⇧", other: "Left Shift" },
  fn: { mac: "Fn", other: "Fn" },
};

/** How a modifier held alone is shown, for a keys string that is one. */
export const loneModifier = (keys: string) =>
  Object.hasOwn(LONE_MODIFIERS, keys.toLowerCase())
    ? LONE_MODIFIERS[keys.toLowerCase()]
    : undefined;

const GLYPHS: Record<string, string> = {
  space: "Space",
  enter: "⏎",
  escape: "⎋",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  backspace: "⌫",
  tab: "⇥",
  pageup: "⇞",
  pagedown: "⇟",
};

const WORDS: Record<string, string> = {
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  tab: "Tab",
  pageup: "PgUp",
  pagedown: "PgDn",
};

export function formatKeys(keys: string, mac = isMac()): string {
  const lone = loneModifier(keys);
  if (lone !== undefined) return mac ? lone.mac : lone.other;
  const chord = parseKeys(keys);
  const key = (mac ? undefined : WORDS[chord.key]) ?? GLYPHS[chord.key] ?? chord.key.toUpperCase();
  if (mac) {
    return `${chord.ctrl ? "⌃" : ""}${chord.mod ? "⌘" : ""}${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${key}`;
  }
  return [(chord.mod || chord.ctrl) && "Ctrl", chord.alt && "Alt", chord.shift && "Shift", key]
    .filter(Boolean)
    .join("+");
}

/**
 * A key cap inside a button or beside a choice: the button's own text colour at full strength, in a
 * hairline outline of it, so the hint reads on a primary fill as well as on a ghost button.
 */
export const KEY_CAP =
  "inline-flex items-center rounded-2xs border border-current/40 px-1 font-mono text-caption leading-4";
