const NAMED: Readonly<Record<string, number>> = {
  return: 0xff0d,
  enter: 0xff0d,
  tab: 0xff09,
  escape: 0xff1b,
  esc: 0xff1b,
  backspace: 0xff08,
  delete: 0xffff,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  pageup: 0xff55,
  page_up: 0xff55,
  pagedown: 0xff56,
  page_down: 0xff56,
  end: 0xff57,
  space: 0x20,
  shift: 0xffe1,
  ctrl: 0xffe3,
  control: 0xffe3,
  alt: 0xffe9,
  super: 0xffeb,
  cmd: 0xffeb,
  meta: 0xffeb,
};

const MODIFIERS = new Set([0xffe1, 0xffe3, 0xffe9, 0xffeb]);

/** The X keysym of one character: Latin-1 as itself, anything else in the Unicode range. */
export const keysymOfChar = (char: string): number | undefined => {
  if (char === "\n" || char === "\r") return 0xff0d;
  if (char === "\t") return 0xff09;
  const point = char.codePointAt(0);
  if (point === undefined || point < 0x20 || point === 0x7f) return undefined;
  return point <= 0xff ? point : 0x01000000 + point;
};

const keysymOfName = (name: string): number | undefined => {
  const named = NAMED[name.toLowerCase()];
  if (named !== undefined) return named;
  const fn = /^f(\d{1,2})$/i.exec(name);
  if (fn !== null) {
    const n = Number(fn[1]);
    return n >= 1 && n <= 12 ? 0xffbe + n - 1 : undefined;
  }
  return Array.from(name).length === 1 ? keysymOfChar(name) : undefined;
};

/** The keysyms of every character of `text`, in order; a character with none is left out. */
export const keysymsOfText = (text: string): ReadonlyArray<number> =>
  Array.from(text).flatMap((char) => keysymOfChar(char) ?? []);

/**
 * A chord such as `ctrl+shift+t` or `Return` as keysyms, modifiers first; `undefined` when a part
 * names no key, or a key follows the last one.
 */
export const keysymsOfChord = (chord: string): ReadonlyArray<number> | undefined => {
  const plus = chord === "+" || chord.endsWith("++");
  const named = plus ? chord.slice(0, -1) : chord;
  const parts = [...named.split("+").filter((part) => part !== ""), ...(plus ? ["+"] : [])];
  const keysyms: number[] = [];
  for (const part of parts) {
    const keysym = keysymOfName(part.trim());
    if (keysym === undefined) return undefined;
    keysyms.push(keysym);
  }
  if (keysyms.length === 0) return undefined;
  const held = keysyms.slice(0, -1);
  return held.every((keysym) => MODIFIERS.has(keysym)) ? keysyms : undefined;
};
