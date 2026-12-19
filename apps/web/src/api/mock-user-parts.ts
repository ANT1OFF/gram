import type { ScreenContext } from "@gram/contracts";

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
