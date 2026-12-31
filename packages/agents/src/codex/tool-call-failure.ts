import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";

type ToolCall = Extract<ThreadItem, { type: "mcpToolCall" }>;

/** Why an MCP call failed: Codex's own error, else the words the server answered it with. */
export const toolCallFailure = ({
  error,
  result,
}: {
  readonly error: ToolCall["error"];
  readonly result: Pick<NonNullable<ToolCall["result"]>, "content"> | null;
}): string => {
  const answered = (result?.content ?? [])
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      "text" in part &&
      typeof part["text"] === "string"
        ? [part["text"]]
        : [],
    )
    .join("\n")
    .trim();
  return error?.message || answered || "The tool call failed";
};
