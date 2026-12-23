/** A piece of a command as the ask draws it. */
export type CommandPiece =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "escape"; readonly text: string }
  | { readonly kind: "newline" };

export interface CommandDisplay {
  readonly pieces: ReadonlyArray<CommandPiece>;
  /**
   * It has control, bidirectional, zero-width, blank or other invisible code points. A tab is
   * drawn as its code but doesn't count: scripts are full of them.
   */
  readonly hidden: boolean;
  /** It has visible characters outside ASCII, which may be look-alikes. */
  readonly nonAscii: boolean;
}

const INVISIBLE =
  /[\p{White_Space}\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2800\ufffc\u{1d159}]/u;

const invisible = (code: number): boolean =>
  code !== 0x20 && INVISIBLE.test(String.fromCodePoint(code));

const escapeOf = (code: number): string =>
  code === 0x09
    ? "\\t"
    : code === 0x0d
      ? "\\r"
      : code <= 0xffff
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : `\\u{${code.toString(16)}}`;

/**
 * A command as the ask shows it: every code point a person couldn't see drawn as its code, line
 * breaks as breaks, and nothing else changed. What runs is the command itself, never this. The
 * same drawing is for any text a server worded that a main-owned window shows: a thread's title,
 * a person's name, a reason, a server's or a workspace's name. A window must draw an escape piece
 * unlike text, since `\\u202e` typed out and the character itself give the same letters.
 */
export const displayCommand = (command: string): CommandDisplay => {
  const pieces: Array<CommandPiece> = [];
  let text = "";
  let hidden = false;
  let nonAscii = false;
  const flush = () => {
    if (text !== "") pieces.push({ kind: "text", text });
    text = "";
  };
  for (let index = 0; index < command.length;) {
    const code = command.codePointAt(index) ?? 0;
    index += code > 0xffff ? 2 : 1;
    if (code === 0x0a) {
      flush();
      pieces.push({ kind: "newline" });
    } else if (invisible(code)) {
      flush();
      if (code !== 0x09) hidden = true;
      pieces.push({ kind: "escape", text: escapeOf(code) });
    } else {
      if (code > 0x7e) nonAscii = true;
      text += String.fromCodePoint(code);
    }
  }
  flush();
  return { pieces, hidden, nonAscii };
};
