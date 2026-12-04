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

/**
 * The session's events and failures with every value its shared servers were given replaced by
 * the server's name (`sharedValueScrubber`), whichever agent and whichever field carries it: a
 * notice, an exit reason, a tool's output, a server's stderr in a startup failure.
 */
export const sharedValueScrubbing = (servers: ReadonlyArray<SessionMcpServer> | undefined) => {
  const scrub = sharedValueScrubber(servers);
  return {
    event: (event: AgentEvent): AgentEvent => {
      const text = JSON.stringify(event);
      const scrubbed = scrub(text);
      if (scrubbed === text) return event;
      const parsed: unknown = JSON.parse(scrubbed);
      return Option.getOrElse(decodeEvent(parsed), () => LEFT_OUT);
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
