import * as Schema from "effect/Schema";
import { CodexHome } from "./codex-home.ts";
import { ThreadId } from "./ids.ts";

/** The thread a fork came from (`Thread.forkedFrom`), and the agent session it resumes. */
export const ForkedFrom = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  agentSessionId: Schema.optionalKey(Schema.String),
  codexHome: Schema.optionalKey(CodexHome),
});

/** Where a branch left its source, and what came with it (`Thread.branchedAt`). */
export const BranchedAt = Schema.Struct({
  messageId: Schema.optionalKey(Schema.String),
  conversation: Schema.Literals(["kept", "retold"]),
  files: Schema.Literals(["point", "latest"]),
});
