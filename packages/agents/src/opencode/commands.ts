import type { SlashCommand } from "@gram/contracts";
import type { OpenCodeCommand } from "./protocol.ts";

/** OpenCode compacts by a call of its own rather than a command. */
export const COMPACT = "compact";

const COMPACT_COMMAND: SlashCommand = {
  name: COMPACT,
  description: "Summarise the conversation so far to free up context",
  alone: true,
};

const HANDLED_ELSEWHERE_OR_OUTSIDE_THE_THREAD = new Set(["automation", COMPACT]);

/**
 * The commands a session offers. One written by the user or the repository may run a shell line of
 * its own as OpenCode reads it, which raises no request, and may stand in for one of OpenCode's
 * under the same name, which OpenCode doesn't tell. So a session that asks a person first
 * offers only the compaction, which is no command of OpenCode's.
 */
export const commandsOffered = (
  commands: ReadonlyArray<OpenCodeCommand>,
  asksFirst: boolean,
): ReadonlyArray<SlashCommand> => [
  ...commands
    .filter(({ name }) => !asksFirst && !HANDLED_ELSEWHERE_OR_OUTSIDE_THE_THREAD.has(name))
    .map(({ name, description }) => ({ name, description: description ?? "" })),
  COMPACT_COMMAND,
];

/** The offered command a message is, and what follows its name. */
export const commandIn = (
  text: string,
  offered: ReadonlyArray<SlashCommand>,
): { readonly name: string; readonly rest: string } | undefined => {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const command = offered.find(({ name }) => name === match?.[1]);
  const rest = match?.[2] ?? "";
  if (command === undefined || (command.alone === true && rest !== "")) return undefined;
  return { name: command.name, rest };
};
