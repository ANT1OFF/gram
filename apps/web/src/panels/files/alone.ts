import type { Thread } from "@gram/contracts";
import { createContext, useContext } from "react";

/** What a page that shows the Files panel without the app gives in the app's place. */
export interface FilesAlone {
  /** The thread as the server has it: such a page keeps no list of threads. */
  readonly thread: Thread;
  /** Takes a file's mention, as `@` would write it; no mentions are offered when left out. */
  readonly onMention?: ((mention: string) => void) | undefined;
  /** What Try again does where the files can't be read; they are asked for again when left out. */
  readonly onAgain?: (() => void) | undefined;
}

const AloneContext = createContext<FilesAlone | undefined>(undefined);

export const FilesAloneProvider = AloneContext.Provider;

/**
 * Set where the Files panel stands on a page without the app: what only the app has (its composer,
 * the PR tab, an editor on the person's computer) is then left out or handed to that page.
 */
export const useFilesAlone = () => useContext(AloneContext);
