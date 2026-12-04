import {
  AgentEvent,
  AgentUnavailable,
  sharedValueScrubber,
  type SessionMcpServer,
} from "@gram/contracts";
import * as Schema from "effect/Schema";

const literalsOf = (root: unknown): ReadonlySet<string> => {
  const seen = new Set<unknown>();
  const found = new Set<string>();
  const visit = (node: unknown) => {
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    const fields = Object.entries(node);
    const literal: unknown = fields.find(([key]) => key === "literal")?.[1];
    if (
      fields.some(([key, value]) => key === "_tag" && value === "Literal") &&
      typeof literal === "string"
    )
      found.add(literal);
    for (const [, value] of fields) visit(value);
  };
  visit(root);
  return found;
};

/**
 * Every fixed word an agent event's schema uses (a `type`, a status, a reason, a mode): public
 * vocabulary, never a secret, and never scrubbed, so no stored value can change one.
 */
export const EVENT_WORDS: ReadonlySet<string> = literalsOf(AgentEvent.ast);

const isEvent = Schema.is(AgentEvent);

const LEFT_OUT: AgentEvent = {
  type: "notice",
  level: "warning",
  message: "Gram left out a message from the agent that held a value it keeps for an MCP server.",
};

const plain = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * The fields whose text an agent writes freely and the person reads: message, reasoning and plan
 * text, tool output, an error's or notice's text, an exit reason. Everything under one of them is
 * scrubbed; no other field ever is, so nothing the server stores or acts on (a model, a folder, an
 * id, a name, a status) can be changed by a stored value.
 */
export const FREE_TEXT_FIELDS: ReadonlySet<string> = new Set([
  "message",
  "delta",
  "text",
  "detail",
  "description",
  "objective",
  "content",
  "output",
  "error",
  "errorText",
  "reason",
  "stderr",
]);

const scrubbedLeaves = (
  value: unknown,
  scrub: (text: string) => string,
  freeText: boolean,
): unknown => {
  if (typeof value === "string") return freeText && !EVENT_WORDS.has(value) ? scrub(value) : value;
  if (Array.isArray(value)) return value.map((each) => scrubbedLeaves(each, scrub, freeText));
  if (typeof value !== "object" || value === null || !plain(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      scrubbedLeaves(each, scrub, freeText || FREE_TEXT_FIELDS.has(key)),
    ]),
  );
};

/**
 * The session's events and failures with every value its shared servers were given replaced by
 * the server's name (`sharedValueScrubber`), whichever agent and whichever field carries it: a
 * notice, an exit reason, a tool's output, a server's stderr in a startup failure. Only the text
 * under `FREE_TEXT_FIELDS` is scrubbed, never a key or a word the event schema fixes
 * (`EVENT_WORDS`), so an event stays the event it was. Should one still not read as an event after
 * its scrub, a notice that something was left out takes its place, never the event as it was.
 */
export const sharedValueScrubbing = (
  servers: ReadonlyArray<SessionMcpServer> | undefined,
  keys: ReadonlyArray<{
    readonly name: string;
    readonly values: Readonly<Record<string, string>>;
  }> = [],
) => {
  const all: ReadonlyArray<SessionMcpServer> = [
    ...(servers ?? []),
    ...keys.map((each): SessionMcpServer => ({
      type: "http",
      name: each.name,
      url: "",
      headers: each.values,
    })),
  ];
  const scrub = sharedValueScrubber(all);
  const active = all.some(
    (server) =>
      Object.keys((server.type === "stdio" ? server.env : server.headers) ?? {}).length > 0,
  );
  let changed = false;
  const tracked = (text: string) => {
    const scrubbed = scrub(text);
    if (scrubbed !== text) changed = true;
    return scrubbed;
  };
  return {
    event: (event: AgentEvent): AgentEvent => {
      if (!active) return event;
      changed = false;
      const scrubbed = scrubbedLeaves(event, tracked, false);
      if (!changed) return event;
      return isEvent(scrubbed) ? scrubbed : LEFT_OUT;
    },
    failure: (error: AgentUnavailable): AgentUnavailable => {
      const message = scrub(error.message);
      return message === error.message
        ? error
        : new AgentUnavailable({
            agent: error.agent,
            message,
            ...(error.reason === undefined ? {} : { reason: error.reason }),
          });
    },
  };
};
