import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";

import { useOutgoingStore } from "@/stores/outgoing";

import { forgetOutgoing, takeBack } from "./outbox";

/** What a message that doesn't interrupt goes out with. */
export const PLAIN: unknown = expect.not.objectContaining({ interrupt: true });
export const INTERRUPTS: unknown = expect.objectContaining({ interrupt: true });

/** The messages that say they weren't sent, with why. */
export const notSent = () =>
  useOutgoingStore.getState().all.flatMap(({ state, why }) => (state === "failed" ? [why] : []));

/** Waits for a message to say it wasn't sent, then puts it back in the prompt box, as its button does. */
export const putBack = async (why?: string | RegExp) => {
  await waitFor(() => expect(notSent()).toHaveLength(1));
  if (why !== undefined) expect(notSent()[0]).toMatch(why);
  const failed = useOutgoingStore.getState().all.find(({ state }) => state === "failed")!;
  act(() => takeBack(failed.id));
};

/** Forgets every message on its way, between tests. */
export const resetOutgoing = () => {
  for (const { id } of useOutgoingStore.getState().all) forgetOutgoing(id);
};
