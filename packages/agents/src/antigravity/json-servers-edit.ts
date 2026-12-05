import { isDeepStrictEqual } from "node:util";

interface Member {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly valueStart: number;
}

interface ObjectSpan {
  readonly open: number;
  readonly close: number;
  readonly members: ReadonlyArray<Member>;
}

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

const skipWhitespace = (text: string, from: number) => {
  let at = from;
  while (at < text.length && WHITESPACE.has(text[at]!)) at += 1;
  return at;
};

const stringEnd = (text: string, quote: number) => {
  let at = quote + 1;
  while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
  return at + 1;
};

const valueEnd = (text: string, from: number): number => {
  const first = text[from];
  if (first === '"') return stringEnd(text, from);
  if (first === "{" || first === "[") {
    let depth = 0;
    let at = from;
    for (;;) {
      const char = text[at];
      if (char === '"') {
        at = stringEnd(text, at);
        continue;
      }
      if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) return at + 1;
      }
      at += 1;
    }
  }
  let at = from;
  while (at < text.length && !",}] \t\n\r".includes(text[at]!)) at += 1;
  return at;
};

const objectAt = (text: string, open: number): ObjectSpan => {
  const members: Array<Member> = [];
  let at = skipWhitespace(text, open + 1);
  while (text[at] === '"') {
    const keyEnd = stringEnd(text, at);
    const parsed: unknown = JSON.parse(text.slice(at, keyEnd));
    const key = typeof parsed === "string" ? parsed : "";
    const valueStart = skipWhitespace(text, skipWhitespace(text, keyEnd) + 1);
    const end = valueEnd(text, valueStart);
    members.push({ key, start: at, end, valueStart });
    at = skipWhitespace(text, end);
    if (text[at] === ",") at = skipWhitespace(text, at + 1);
  }
  return { open, close: at, members };
};

const indentOf = (text: string, at: number) => {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const withMember = (text: string, object: ObjectSpan, key: string, value: unknown) => {
  const inside = text.slice(object.open, object.close);
  const last = object.members.at(-1);
  if (!inside.includes("\n") && last !== undefined) {
    const member = `,${JSON.stringify(key)}:${JSON.stringify(value)}`;
    return `${text.slice(0, last.end)}${member}${text.slice(last.end)}`;
  }
  const outer = indentOf(text, object.open);
  const indent = last === undefined ? `${outer}  ` : indentOf(text, object.members[0]!.start);
  const member = `${JSON.stringify(key)}: ${JSON.stringify(value, null, 2).replaceAll("\n", `\n${indent}`)}`;
  return last === undefined
    ? `${text.slice(0, object.open + 1)}\n${indent}${member}\n${outer}${text.slice(object.close)}`
    : `${text.slice(0, last.end)},\n${indent}${member}${text.slice(last.end)}`;
};

const withoutMember = (text: string, object: ObjectSpan, index: number) => {
  const { members } = object;
  const member = members[index]!;
  if (index < members.length - 1) {
    return `${text.slice(0, member.start)}${text.slice(members[index + 1]!.start)}`;
  }
  if (index > 0) return `${text.slice(0, members[index - 1]!.end)}${text.slice(member.end)}`;
  return `${text.slice(0, object.open + 1)}${text.slice(object.close)}`;
};

const serversIn = (current: string) =>
  objectAt(
    current,
    objectAt(current, skipWhitespace(current, 0))
      .members.filter((member) => member.key === "mcpServers")
      .at(-1)!.valueStart,
  );

/** One server added to, or taken out of, a config's `mcpServers`. */
export type ServersEdit =
  | { readonly kind: "add"; readonly name: string; readonly entry: Record<string, unknown> }
  | { readonly kind: "remove"; readonly name: string };

/**
 * Why an edit wasn't made: the text isn't a JSON object whose `mcpServers` is an object (a blank
 * file included), the name is taken, or there is no server of that name.
 */
export type ServersEditRefusal = "malformed" | "exists" | "missing";

/**
 * `text` (absent: no file yet) with one server added to or taken out of its `mcpServers`, and every
 * other character as it was: other servers, keys and values the editor doesn't know, numbers no
 * parse would keep exactly, key order and spacing. The result is checked to parse as the same
 * document with only that change, and refused otherwise.
 */
export const editServers = (
  text: string | undefined,
  edit: ServersEdit,
): { readonly text: string } | { readonly refused: ServersEditRefusal } => {
  if (text === undefined) {
    return edit.kind === "remove"
      ? { refused: "missing" }
      : { text: `${JSON.stringify({ mcpServers: { [edit.name]: edit.entry } }, null, 2)}\n` };
  }
  let before: unknown;
  try {
    before = JSON.parse(text);
  } catch {
    return { refused: "malformed" };
  }
  if (!isRecord(before)) return { refused: "malformed" };
  const servers = before["mcpServers"];
  if (servers !== undefined && !isRecord(servers)) return { refused: "malformed" };
  const has = servers !== undefined && Object.hasOwn(servers, edit.name);
  if (edit.kind === "add" && has) return { refused: "exists" };
  if (edit.kind === "remove" && !has) return { refused: "missing" };

  let next: string;
  if (edit.kind === "add") {
    next =
      servers === undefined
        ? withMember(text, objectAt(text, skipWhitespace(text, 0)), "mcpServers", {
            [edit.name]: edit.entry,
          })
        : withMember(text, serversIn(text), edit.name, edit.entry);
  } else {
    next = text;
    for (;;) {
      const object = serversIn(next);
      const index = object.members.findIndex((member) => member.key === edit.name);
      if (index === -1) break;
      next = withoutMember(next, object, index);
    }
  }

  const { [edit.name]: _changed, ...others } = servers ?? {};
  const expected = {
    ...before,
    mcpServers: edit.kind === "add" ? { ...others, [edit.name]: edit.entry } : others,
  };
  try {
    return isDeepStrictEqual(JSON.parse(next), expected)
      ? { text: next }
      : { refused: "malformed" };
  } catch {
    return { refused: "malformed" };
  }
};
