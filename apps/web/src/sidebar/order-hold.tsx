import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type PointerEvent,
} from "react";

/**
 * `items` in the order `shown` had them: rows already on screen keep their places, a row that left
 * leaves, and a new row joins at the end in its own order, so nothing above it moves.
 */
export function heldOrder<T>(
  shown: readonly T[],
  items: readonly T[],
  key: (item: T) => string,
): readonly T[] {
  const byKey = new Map(items.map((item) => [key(item), item]));
  const kept: T[] = [];
  const placed = new Set<string>();
  for (const before of shown) {
    const id = key(before);
    const now = byKey.get(id);
    if (now === undefined) continue;
    kept.push(now);
    placed.add(id);
  }
  if (kept.length === items.length) {
    return kept.every((item, i) => item === items[i]) ? items : kept;
  }
  for (const item of items) if (!placed.has(key(item))) kept.push(item);
  return kept;
}

/** Whether a list's order is held, kept outside React so a change re-renders only the lists. */
export interface OrderHoldStore {
  readonly held: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

const NEVER: OrderHoldStore = { held: () => false, subscribe: () => () => {} };

const Held = createContext<OrderHoldStore>(NEVER);

/** Hands a list's hold (`useOrderHold`) to the `useHeldOrder` lists inside it. */
export const OrderHeld = Held.Provider;

/**
 * Holds the order of the sidebar's lists while the pointer is over them, or the keyboard's focus is
 * in them, so a row doesn't slide from under a click when a worker starts or asks. Each row still
 * shows its state as it changes; the new order lands when the pointer and focus leave. Spread
 * `handlers` on the lists' container and give `store` to `OrderHeld` inside it. The container
 * itself never re-renders for it.
 */
export function useOrderHold(): {
  readonly store: OrderHoldStore;
  readonly handlers: OrderHoldHandlers;
} {
  const [hold] = useState(() => {
    let pointer = false;
    let keyboard = false;
    const listeners = new Set<() => void>();
    const set = (next: { pointer?: boolean; keyboard?: boolean }) => {
      const was = pointer || keyboard;
      pointer = next.pointer ?? pointer;
      keyboard = next.keyboard ?? keyboard;
      if ((pointer || keyboard) !== was) for (const listener of listeners) listener();
    };
    const store: OrderHoldStore = {
      held: () => pointer || keyboard,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
    const handlers: OrderHoldHandlers = {
      onPointerEnter: (event) => {
        if (event.pointerType !== "touch") set({ pointer: true });
      },
      onPointerLeave: () => set({ pointer: false }),
      onFocus: (event) => set({ keyboard: focusVisible(event.target) }),
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) set({ keyboard: false });
      },
    };
    return { store, handlers };
  });
  return hold;
}

export interface OrderHoldHandlers {
  readonly onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
}

const focusVisible = (target: Element): boolean => {
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
};

/** `items` as the sidebar shows them: as given, or in the order they had while the hold is on. */
export function useHeldOrder<T>(items: readonly T[], key: (item: T) => string): readonly T[] {
  const store = useContext(Held);
  const held = useSyncExternalStore(store.subscribe, store.held, store.held);
  const [state, setState] = useState({ items, held, shown: items });
  if (state.items !== items || state.held !== held) {
    const shown = held ? heldOrder(state.shown, items, key) : items;
    setState({ items, held, shown });
    return shown;
  }
  return state.shown;
}
