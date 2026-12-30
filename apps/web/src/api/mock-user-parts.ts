import type { ScreenContext, UserInput } from "@gram/contracts";

/** The parts under a user message's text that the mock adds as the server would: its notes. */
export const userNoteParts = (
  id: string,
  waitNote: string | undefined,
  screen: ScreenContext | undefined,
) => [
  ...(waitNote === undefined
    ? []
    : [{ type: "data-wait-note" as const, id, data: { text: waitNote } }]),
  ...(screen === undefined ? [] : [{ type: "data-screen" as const, id, data: screen }]),
];

/** What a user message's metadata says of how it was sent, and the id it was sent under. */
export const sentAs = (
  { clientMessageId }: UserInput,
  delivery: "steer" | "interrupt" | undefined,
) => ({
  ...(delivery === undefined ? {} : { delivery }),
  ...(clientMessageId === undefined ? {} : { clientMessageId }),
});

/** `input` with who wrote it, as the server establishes it. */
export const authoredInput = (input: UserInput): UserInput => {
  if (input.author !== undefined) return input;
  if (input.notice !== undefined) return { ...input, author: "server" };
  return input.origin === undefined ? { ...input, author: "user" } : input;
};
