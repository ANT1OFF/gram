import {
  AgentEvent,
  AgentUnavailable,
  sharedValueScrubber,
  type SessionMcpServer,
} from "@gram/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeEvent = Schema.decodeUnknownOption(AgentEvent);

const LEFT_OUT: AgentEvent = {
  type: "notice",
  level: "warning",
  message: "Gram left out a message from the agent that held a value it keeps for an MCP server.",
};

const plain = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const scrubbedLeaves = (value: unknown, scrub: (text: string) => string): unknown => {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map((each) => scrubbedLeaves(each, scrub));
  if (typeof value !== "object" || value === null || !plain(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      key === "type" ? each : scrubbedLeaves(each, scrub),
    ]),
  );
};

/**
 * The session's events and failures with every value its shared servers were given replaced by
 * the server's name (`sharedValueScrubber`), whichever agent and whichever field carries it: a
 * notice, an exit reason, a tool's output, a server's stderr in a startup failure. Only the
 * event's text is scrubbed, never its keys or kinds; an event the scrub left unreadable is
 * replaced by a notice that something was left out, never passed on as it was.
 */
export const sharedValueScrubbing = (servers: ReadonlyArray<SessionMcpServer> | undefined) => {
  const scrub = sharedValueScrubber(servers);
  let changed = false;
  const tracked = (text: string) => {
    const scrubbed = scrub(text);
    if (scrubbed !== text) changed = true;
    return scrubbed;
  };
  return {
    event: (event: AgentEvent): AgentEvent => {
      changed = false;
      const scrubbed = scrubbedLeaves(event, tracked);
      if (!changed) return event;
      return Option.getOrElse(decodeEvent(scrubbed), () => LEFT_OUT);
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
