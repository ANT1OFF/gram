import { useDraftStore } from "@/stores/drafts";
import { useOutgoingStore } from "@/stores/outgoing";

const KEEPS_NOTHING = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

/**
 * Empties the page and the tab of what the person wrote and hasn't sent. The page keeps nothing in
 * the tab after that, so an answer still on its way, or a key typed, brings none of it back.
 */
export const forgetUnsent = (): void => {
  for (const { persist } of [useDraftStore, useOutgoingStore]) persist.clearStorage();
  useDraftStore.persist.setOptions({ storage: KEEPS_NOTHING });
  useOutgoingStore.persist.setOptions({ storage: KEEPS_NOTHING });
  useDraftStore.setState({ text: {}, edits: {} });
  useOutgoingStore.setState({ all: [] });
};
