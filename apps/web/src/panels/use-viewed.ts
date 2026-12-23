import type { DiffFile, ThreadId } from "@gram/contracts";
import { useMemo } from "react";

import {
  fileFingerprint,
  useViewedFiles,
  viewedState,
  type ViewedState,
} from "@/stores/viewed-files";

/** Which files of a diff the person has viewed, and the way to say so. */
export interface Viewed {
  /** How many of the diff's files are viewed. */
  readonly count: number;
  of(path: string): ViewedState;
  set(path: string, viewed: boolean): void;
}

/** `files`' viewed marks in `threadId`; `stamp` is the checkout's state (`fileFingerprint`). */
export function useViewed(
  threadId: ThreadId,
  scope: string,
  files: readonly DiffFile[],
  stamp: string,
): Viewed {
  const marks = useViewedFiles((s) => s.byThread[threadId]?.files);
  const prints = useMemo(
    () => new Map(files.map((file) => [file.path, fileFingerprint(file, stamp)])),
    [files, stamp],
  );
  return useMemo(() => {
    const of = (path: string) => {
      const print = prints.get(path);
      return print === undefined ? undefined : viewedState(marks, path, scope, print);
    };
    return {
      count: files.filter((file) => of(file.path) === "viewed").length,
      of,
      set: (path, viewed) => {
        const print = prints.get(path);
        if (!viewed) useViewedFiles.getState().unmark(threadId, path);
        else if (print !== undefined) {
          useViewedFiles.getState().mark(threadId, path, scope, print);
        }
      },
    };
  }, [files, marks, prints, scope, threadId]);
}
