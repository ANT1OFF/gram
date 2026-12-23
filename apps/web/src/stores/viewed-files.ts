import { fieldsOf, type DiffFile, type ThreadId } from "@gram/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

const THREADS_KEPT = 100;

type FingerprintByScopeByPath = Readonly<Record<string, Readonly<Record<string, string>>>>;

interface ThreadMarks {
  readonly at: number;
  readonly files: FingerprintByScopeByPath;
}

type ByThread = Readonly<Record<string, ThreadMarks>>;

/** `changed`: viewed in this scope, and different since. */
export type ViewedState = "viewed" | "changed" | undefined;

const hash = (text: string): string => {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(36) + (a >>> 0).toString(36);
};

/**
 * Stands for `file` as it reads now. A file listed without its patch (binary, too large) has only
 * `stamp`, the checkout's state, to say it may have changed.
 */
export const fileFingerprint = (file: DiffFile, stamp: string): string =>
  hash(
    [
      file.status,
      file.oldPath ?? "",
      file.patch === "" ? `${file.additions}:${file.deletions}:${stamp}` : file.patch,
    ].join("\n"),
  );

/** A patch viewed in one scope is viewed in the others: committing it doesn't bring it back. */
export function viewedState(
  marks: FingerprintByScopeByPath | undefined,
  path: string,
  scope: string,
  fingerprint: string,
): ViewedState {
  const seen = marks?.[path];
  if (seen === undefined) return undefined;
  if (Object.values(seen).includes(fingerprint)) return "viewed";
  return seen[scope] === undefined ? undefined : "changed";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** What storage held, without what isn't a mark, the threads marked last kept. */
export function keptMarks(raw: unknown): ByThread {
  if (!isRecord(raw)) return {};
  const threads = Object.entries(raw).flatMap(([id, value]): [string, ThreadMarks][] => {
    if (!isRecord(value) || typeof value["at"] !== "number" || !isRecord(value["files"])) return [];
    const files = Object.entries(value["files"]).flatMap(([path, scopes]) => {
      if (!isRecord(scopes)) return [];
      const kept = Object.entries(scopes).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      );
      return kept.length === 0 ? [] : [[path, Object.fromEntries(kept)] as const];
    });
    return [[id, { at: value["at"], files: Object.fromEntries(files) }]];
  });
  return Object.fromEntries(threads.toSorted((a, b) => a[1].at - b[1].at).slice(-THREADS_KEPT));
}

interface ViewedFilesState {
  readonly byThread: ByThread;
  mark(threadId: ThreadId, path: string, scope: string, fingerprint: string): void;
  unmark(threadId: ThreadId, path: string): void;
}

/** The files a person has marked viewed in each thread's diff, kept on this device only. */
export const useViewedFiles = create<ViewedFilesState>()(
  persist(
    (set) => {
      const update = (
        threadId: ThreadId,
        change: (files: FingerprintByScopeByPath) => FingerprintByScopeByPath,
      ) =>
        set((s) => ({
          byThread: keptMarks({
            ...s.byThread,
            [threadId]: { at: Date.now(), files: change(s.byThread[threadId]?.files ?? {}) },
          }),
        }));
      return {
        byThread: {},
        mark: (threadId, path, scope, fingerprint) =>
          update(threadId, (files) => ({
            ...files,
            [path]: { ...files[path], [scope]: fingerprint },
          })),
        unmark: (threadId, path) => update(threadId, ({ [path]: _, ...rest }) => rest),
      };
    },
    {
      name: "gram.viewedFiles",
      version: 1,
      storage: createJSONStorage(() => globalThis.localStorage),
      partialize: ({ byThread }) => ({ byThread }),
      merge: (persisted, current) => ({
        ...current,
        byThread: keptMarks(fieldsOf(persisted).get("byThread")),
      }),
    },
  ),
);
