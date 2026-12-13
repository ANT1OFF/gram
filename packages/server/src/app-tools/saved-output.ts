import type { AgentSession } from "@gram/agents";
import { AppToolError, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ANTIGRAVITY_OWNED_HOME } from "../gateway/antigravity-owned-home.ts";
import { anchoredRequest } from "../orchestration/anchored-files.ts";
import { defineAppTool } from "./definition.ts";

const tool = "read_saved_output";
const conversation = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const unavailable = () =>
  new AppToolError({
    tool,
    message: "No readable saved output for this step in the current session (4 MiB file limit).",
  });
const count = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 }));
const input = Schema.Struct({
  step: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2147483647 })),
  start: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4194304 }))),
  limit: Schema.optionalKey(count),
  search: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
  tail: Schema.optionalKey(count),
});

// Avoid splitting a newline-heavy file into millions of strings.
const excerpt = (text: string, { start = 1, limit = 100, search, tail }: typeof input.Type) => {
  let offset = 0;
  let line = 1;
  if (tail !== undefined) {
    let total = text.endsWith("\n") ? 0 : 1;
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") total++;
    start = Math.max(1, total - tail + 1);
  }
  const lines: Array<{ line: number; text: string }> = [];
  let left = 16384;
  while (offset < text.length) {
    const next = text.indexOf("\n", offset);
    const value = text.slice(offset, next < 0 ? text.length : next).replace(/\r$/, "");
    if (line >= start && (search === undefined || value.includes(search))) {
      if (lines.length >= (tail ?? limit)) return { lines, truncated: true };
      lines.push({ line, text: value.slice(0, left) });
      left -= value.length;
      if (left < 0) return { lines, truncated: true };
    }
    if (next < 0) break;
    offset = next + 1;
    line++;
  }
  return { lines, truncated: false };
};

export const savedOutputTool = (
  dataDir: string,
  sessionFor: (
    thread: ThreadId,
  ) => Effect.Effect<Pick<AgentSession, "antigravityConversationId">, unknown>,
) =>
  defineAppTool({
    descriptor: {
      name: tool,
      class: "read",
      description:
        "Read this Antigravity conversation's saved command output from steps/<step>/output.txt instead of using shell commands. Give the step number, optional 1-based start and limit (default 100, max 300), and optional literal case-sensitive search. Or give step and tail (1–300). Up to 16 Ki characters from files up to 4 MiB.",
    },
    input,
    rejectExcessProperties: true,
    handle: (threadId, args) =>
      Effect.gen(function* () {
        if (
          args.tail !== undefined &&
          (args.start !== undefined || args.search !== undefined || args.limit !== undefined)
        )
          return yield* new AppToolError({ tool, message: "Use tail with step alone." });
        const current = Effect.suspend(() => sessionFor(threadId)).pipe(
          Effect.mapError(unavailable),
        );
        const session = yield* current;
        const id = session.antigravityConversationId;
        if (!id || !conversation.test(id)) return yield* unavailable();
        const within = `.gemini/antigravity-cli/brain/${id}/.system_generated/steps`;
        const text = yield* anchoredRequest<string>(dataDir, {
          op: "read",
          workspaceId: ANTIGRAVITY_OWNED_HOME,
          within,
          rel: `${within}/${args.step}/output.txt`,
          maxBytes: 4 * 1024 * 1024,
        }).pipe(Effect.mapError(unavailable));
        if ((yield* current) !== session) return yield* unavailable();
        return excerpt(text, args);
      }),
  });
