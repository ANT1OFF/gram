import type { LivePiece } from "@gram/contracts/server";
import type { LiveTurn } from "../runtime/thread-runtimes-shape.ts";

/** About how long one piece of a text is: short, since the last is sent again as it grows. */
export const PIECE_CHARS = 600;
const WORD_CHARS = 8_000;
const PART_TEXT_CHARS = 32_000;
const SHORT_TEXT_CHARS = 4_000;
const PART_CHARS = 64_000;
/** What a turn sends in all, in bytes (`sizeOf`): past half of it long texts are cut short, and past it left out. */
export const TURN_BYTES = 1_000_000;

export const LEFT_OUT = "[…]";

const LONG_WORD = /\S{8001,}/g;
const KEY_BEGINS = "-----BEGIN";
const KEY_ENDS = "-----END";
const KEY_HEADER = /^-----BEGIN(?: [A-Z0-9 ]*PRIVATE KEY|[A-Z0-9 ]*-*$)/;
const KEY_FOOTER = /-----END [A-Z0-9 ]*PRIVATE KEY/;
const HEADER_CHARS = 100;
/** Running output this long, in bytes, may have lost its beginning: an adapter keeps only its end. */
export const CUT_FROM = 8_000;
const KEY_TEXT = /[A-Za-z0-9+/=]{60,}(?:\s+[A-Za-z0-9+/]+={0,2}\s*$)?/g;

const isSpace = (text: string, at: number): boolean => /\s/.test(text.charAt(at));

const withoutLongWords = (text: string): string =>
  text.length > WORD_CHARS ? text.replace(LONG_WORD, LEFT_OUT) : text;

const keyBlockAt = (
  text: string,
  start: number,
  at: number,
  lastEnd: number,
): { from: number; to: number } | undefined => {
  const before = text.slice(start, at);
  let from = before.lastIndexOf(KEY_BEGINS);
  while (from !== -1 && !KEY_HEADER.test(text.slice(start + from, start + from + HEADER_CHARS)))
    from = from === 0 ? -1 : before.lastIndexOf(KEY_BEGINS, from - 1);
  if (from === -1) return undefined;
  from += start;
  const ends = from > lastEnd ? -1 : text.indexOf(KEY_ENDS, from);
  if (ends === -1) return { from, to: text.length };
  let to = text.indexOf("\n", ends);
  if (to === -1) to = text.length;
  return to >= at ? { from, to } : undefined;
};

const wholeWords = (text: string, most: number): string => {
  let end = Math.min(text.length, most);
  while (end > 0 && !isSpace(text, end - 1)) end -= 1;
  const block = keyBlockAt(text, 0, end, text.lastIndexOf(KEY_ENDS));
  return text.slice(0, block === undefined ? end : block.from);
};

const withoutCutStart = (tail: string): string => {
  let rest = tail;
  if (Buffer.byteLength(tail) >= CUT_FROM) {
    const line = tail.indexOf("\n");
    const space = line === -1 ? tail.search(/\s/) : line;
    rest = space === -1 ? "" : tail.slice(space);
  }
  const begins = rest.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY/);
  const upTo = begins === -1 ? rest.length : begins;
  let head = rest.slice(0, upTo);
  const footer = head.search(KEY_FOOTER);
  if (footer !== -1) {
    const line = head.indexOf("\n", footer);
    head = line === -1 ? "" : head.slice(line);
  }
  const shown = `${head.replace(KEY_TEXT, LEFT_OUT)}${rest.slice(upTo)}`;
  return rest === tail && footer === -1 ? shown : `${LEFT_OUT}${shown}`;
};

/**
 * `whole` in pieces of about `PIECE_CHARS`, none ending inside a word or a key block. As it
 * grows only its last piece changes. While it is `streaming`, a word or a key block it may still be
 * in is held back. A word longer than any in prose may hold anything, and is left out.
 */
export const piecesOfText = (whole: string, streaming: boolean): ReadonlyArray<string> => {
  const known = withoutLongWords(whole);
  const text = streaming ? wholeWords(known, known.length) : known;
  const pieces: Array<string> = [];
  const lastEnd = text.lastIndexOf(KEY_ENDS);
  let start = 0;
  while (text.length - start > PIECE_CHARS) {
    let end = start + PIECE_CHARS;
    while (end > start && !isSpace(text, end - 1)) end -= 1;
    if (end === start) {
      end = start + PIECE_CHARS;
      while (end < text.length && !isSpace(text, end - 1)) end += 1;
    }
    const block = keyBlockAt(text, start, end, lastEnd);
    if (block !== undefined) end = block.from > start ? block.from : block.to;
    pieces.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length || pieces.length === 0) pieces.push(text.slice(start));
  return pieces;
};

const shortened = (value: unknown, most: number, unfinished: boolean): unknown => {
  if (typeof value === "string") {
    const text = withoutLongWords(unfinished ? withoutCutStart(value) : value);
    if (text.length > most) return `${wholeWords(text, most)}${LEFT_OUT}`;
    return unfinished ? wholeWords(text, text.length) : text;
  }
  if (Array.isArray(value)) return value.map((item) => shortened(item, most, unfinished));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shortened(item, most, unfinished)]),
  );
};

type Loose = Readonly<Record<string, unknown>> & { readonly type: string };

const LARGE_FIELDS = ["output", "input", "data"] as const;

const TRUNCATED = JSON.stringify({ type: "data-truncated", data: {} });

const partBody = (part: Loose, most: number): string => {
  const cut: Record<string, unknown> = Object.fromEntries(
    Object.entries(part).map(([key, value]) => [key, shortened(value, most, false)]),
  );
  if (part["preliminary"] === true) cut["output"] = shortened(part["output"], most, true);
  let body = JSON.stringify(cut);
  for (const field of LARGE_FIELDS) {
    if (body.length <= PART_CHARS) return body;
    if (cut[field] === undefined) continue;
    cut[field] = { truncated: true, bytes: Buffer.byteLength(JSON.stringify(part[field])) };
    body = JSON.stringify(cut);
  }
  return body.length <= PART_CHARS ? body : TRUNCATED;
};

const isText = (part: Loose): part is Loose & { readonly text: string } =>
  (part.type === "text" || part.type === "reasoning") && typeof part["text"] === "string";

const bodiesOf = (part: Loose, short: boolean): ReadonlyArray<string> => {
  if (!isText(part)) {
    const changing = part["preliminary"] === true || part["state"] === "input-streaming";
    return [partBody(part, short || changing ? SHORT_TEXT_CHARS : PART_TEXT_CHARS)];
  }
  const [first = "", ...rest] = piecesOfText(part.text, part["state"] === "streaming");
  return [JSON.stringify({ ...part, text: first }), ...rest.map((text) => JSON.stringify(text))];
};

const PIECE_BYTES = 250;

/** What pieces take where they are kept and sent on, each a JSON text inside another. */
export const sizeOf = (bodies: ReadonlyArray<string>): number =>
  bodies.reduce((sum, body) => sum + PIECE_BYTES + Buffer.byteLength(JSON.stringify(body)), 0);

interface Made {
  readonly size: number;
  readonly values: ReadonlyArray<unknown>;
  readonly short: boolean;
  readonly bodies: ReadonlyArray<string>;
}

/**
 * Makes the pieces of a turn, and keeps those of the parts that haven't changed since. A long text
 * inside a tool call is cut, and what is still too large left out.
 */
export const makePieces = () => {
  const made = new WeakMap<object, Made>();
  const bodies = (part: Loose, short: boolean): Pick<Made, "bodies" | "size"> => {
    const values = Object.values(part);
    const before = made.get(part);
    if (
      before !== undefined &&
      before.short === short &&
      before.values.length === values.length &&
      before.values.every((value, at) => value === values[at])
    )
      return before;
    const now = bodiesOf(part, short);
    const all = { values, short, bodies: now, size: sizeOf(now) };
    made.set(part, all);
    return all;
  };
  return (turn: Pick<LiveTurn, "messages">): ReadonlyArray<LivePiece> => {
    const pieces: Array<LivePiece> = [];
    let bytes = 0;
    for (const { id, metadata, parts } of turn.messages) {
      const message = { id, role: "assistant", ...(metadata === undefined ? {} : { metadata }) };
      const shell = JSON.stringify(message);
      bytes += sizeOf([shell]);
      if (bytes > TURN_BYTES) break;
      pieces.push({ message: id, part: -1, piece: 0, body: shell });
      for (const [at, part] of (parts as ReadonlyArray<Loose>).entries()) {
        const its = bodies(part, bytes > TURN_BYTES / 2);
        if (bytes + its.size > TURN_BYTES) continue;
        bytes += its.size;
        for (const [piece, body] of its.bodies.entries())
          pieces.push({ message: id, part: at, piece, body });
      }
    }
    return pieces;
  };
};
