import { checkoutRoots, type Thread, type ThreadId } from "@gram/contracts";

import type { Api } from "@/api/types";

/** A file or folder to show in the tree: absolute, with the checkout it is in, and a file's line. */
export interface OpenedPath {
  readonly root: string;
  readonly path: string;
  readonly folder: boolean;
  readonly line?: number | undefined;
}

const nameOf = (path: string) => path.split("/").findLast((part) => part !== "") ?? path;

const NAME_PARTS = 3;

/**
 * Where a path as a page names it may be in a thread's checkouts, the likeliest first: under
 * another repository's name (`web/…`, `acme/web/…`, `github.com/acme/web/…`), else in its own.
 */
export function openCandidates(
  thread: Pick<Thread, "checkout" | "currentCheckout" | "extraCheckouts">,
  written: string,
): readonly OpenedPath[] {
  const folder = written.endsWith("/");
  const clean = written.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  const parts = clean.split("/");
  if (clean === "" || parts.includes("..")) return [];
  const roots = checkoutRoots(thread);
  if (clean.startsWith("/")) {
    const root = roots.find((each) => clean === each || clean.startsWith(`${each}/`));
    return [{ root: root ?? roots[0]!, path: clean, folder }];
  }
  const named = (thread.extraCheckouts ?? []).flatMap(({ path, repoRoot }) => {
    const name = nameOf(repoRoot ?? path).toLowerCase();
    const at = parts.slice(0, NAME_PARTS).findIndex((part) => part.toLowerCase() === name);
    const rest = parts.slice(at + 1);
    if (at === -1 || (rest.length === 0 && !(folder && at > 0))) return [];
    return [{ root: path, path: [path, ...rest].join("/"), folder }];
  });
  return [...named, { root: roots[0]!, path: `${roots[0]!}/${clean}`, folder }];
}

const LINE = /^(.*?[^/:]):(\d+)(?::\d+)?$/;

/**
 * The candidate that is there, a file (`src/app.ts:3` at that line) before a folder; the likeliest
 * where none is known to be, so the page says so.
 */
export async function openedPath(
  api: Pick<Api, "fsResolve" | "fsList">,
  thread: Thread,
  written: string,
): Promise<OpenedPath | undefined> {
  const [, named = written, line] = LINE.exec(written) ?? [];
  const candidates = openCandidates(thread, named);
  const [first] = candidates;
  if (first === undefined || first.folder) return first;
  const threadId: ThreadId = thread.id;
  const { files } = await api
    .fsResolve(
      threadId,
      candidates.map(({ path }) => path),
    )
    .catch(() => ({ files: [] }));
  const at = line === undefined ? {} : { line: Number(line) };
  const file = candidates.find(({ path }) => files.some((each) => each.path === path));
  if (file !== undefined) return { ...file, ...at };
  for (const candidate of candidates) {
    const listed = await api.fsList(candidate.path, { threadId }).catch(() => undefined);
    if (listed !== undefined) return { ...candidate, folder: true };
  }
  return { ...first, ...at };
}
