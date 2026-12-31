import { createContext } from "react";

/** The tree's one Tab stop: the path of the item the arrow keys are on. */
export const ActiveItem = createContext<{
  readonly active: string | undefined;
  readonly setActive: (path: string) => void;
}>({ active: undefined, setActive: () => {} });
