import * as Predicate from "effect/Predicate";

const SHELL_TOOL = /bash|shell|exec|command|terminal/i;

const REMOTE_COMMAND =
  /\bgit\s+(?:-\S+(?:\s+[^\s-]\S*)?\s+)*push\b|\bgh\s+pr\s+(?:create|merge|ready|close|reopen|comment|review|edit|update-branch)\b|\bgh\s+(?:run\s+rerun|workflow\s+run)\b/;

const MAX_SCAN = 8_192;

const strings = (value: unknown, depth = 0): ReadonlyArray<string> => {
  if (typeof value === "string") return [value];
  if (depth >= 3 || typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap((each) => strings(each, depth + 1));
};

/** Whether the tool call runs a command that changes what GitHub would say about the thread's PR. */
export const touchesRemote = (toolName: string, input: unknown): boolean =>
  SHELL_TOOL.test(toolName) && REMOTE_COMMAND.test(strings(input).join(" ").slice(0, MAX_SCAN));

/** The command line a shell tool call runs, or `undefined` for any other call. */
export const shellCommandOf = (toolName: string, input: unknown): string | undefined => {
  if (!SHELL_TOOL.test(toolName) || !Predicate.isObject(input)) return undefined;
  const command = input["command"];
  return typeof command === "string" ? command : undefined;
};

/**
 * The program and subcommand of the first command in `command` GitHub reacts to (`touchesRemote`),
 * `gh pr comment` or `git push`, with none of its arguments; `undefined` when there is none.
 */
export const remoteCommandName = (command: string): string | undefined => {
  const match = REMOTE_COMMAND.exec(command.slice(0, MAX_SCAN));
  if (match === null) return undefined;
  return match[0].startsWith("git") ? "git push" : match[0].replace(/\s+/g, " ");
};
