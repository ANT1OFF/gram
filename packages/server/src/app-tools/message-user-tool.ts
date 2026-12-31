import { AppToolError, MESSAGE_USER_TOOL } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineAppTool } from "./definition.ts";

/**
 * `message_user`: the agent's message to the person, for a thread that sends its answers
 * (`sendsReplies`). The call in the transcript is the message (`sentMessageOf`),
 * which every view draws as one, so there is nothing more to store.
 */
export const messageUserTool = defineAppTool({
  descriptor: {
    name: MESSAGE_USER_TOOL,
    class: "self",
    description:
      "Send the person a message in this conversation, in Markdown. This is how you answer them: they may see nothing else you write. Lead with the result or what you need from them, in plain sentences. Set `more` when another message follows this one, such as a line that you've started, and leave it out on your answer.",
  },
  replies: true,
  input: Schema.Struct({
    text: Schema.NonEmptyString,
    more: Schema.optionalKey(Schema.Boolean),
  }),
  handle: (_threadId, { text }) =>
    text.trim() === ""
      ? Effect.fail(
          new AppToolError({ tool: MESSAGE_USER_TOOL, message: "The message has no words in it." }),
        )
      : Effect.succeed({ sent: true }),
});
