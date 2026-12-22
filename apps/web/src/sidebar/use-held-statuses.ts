import { useMemo, useState } from "react";
import { useStore } from "zustand";

import { useExternalSync, useMountEffect } from "@/lib/effects";

import { createStatusHold, type StatusHold } from "./hysteresis";

/**
 * How long a place (a lane, a row's rank, its group, its height) outlasts the status that gave it.
 * An agent rests for a moment between two turns, and a list that followed each rest would reorder
 * and resize under the reader. What a row says of itself, its dot and its words, never waits.
 */
export const PLACE_HOLD_MS = 5_000;

/**
 * `target` as a list places its items by it: a key's first status and a move `immediate` allows
 * apply at once, any other once it has lasted `PLACE_HOLD_MS` (`createStatusHold`).
 */
export function useHeldStatuses<K, V>(
  target: ReadonlyMap<K, V>,
  immediate: (from: V, to: V) => boolean,
): ReadonlyMap<K, V> {
  const [hold] = useState(() => createStatusHold<K, V>(PLACE_HOLD_MS, immediate));
  useMountEffect(() => () => hold.dispose());
  return useShownStatuses(hold, target);
}

/** `useHeldStatuses` over a hold that several views share, so all of them show the same places. */
export function useShownStatuses<K, V>(
  hold: StatusHold<K, V>,
  target: ReadonlyMap<K, V>,
): ReadonlyMap<K, V> {
  useExternalSync(() => hold.update(target), [hold, target]);
  const held = useStore(hold.store, (s) => s.shown);
  return useMemo(
    () => new Map([...target].map(([key, status]) => [key, held.get(key) ?? status])),
    [target, held],
  );
}
