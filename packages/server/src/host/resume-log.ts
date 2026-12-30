import type { HostId, Thread, ThreadId } from "@gram/contracts";
import type { StopMarks } from "./stop-marks.ts";

const NAMED_MAX = 50;

/**
 * The threads a resume left blocked, for its log, as a count can't say which they are. `keptOnce`
 * are those of which a stop did keep work, so not getting it back may lose it; `neverKept` those
 * of which this Gram knows of nothing kept; `blockedArchived` how many of both are archived. Ids
 * alone: no title, path or branch.
 */
export const blockedInLog = (
  id: HostId,
  stops: Pick<StopMarks, "keptOf">,
  placed: ReadonlyArray<{
    readonly thread: Pick<Thread, "id" | "parked">;
    readonly cwds: ReadonlyArray<string>;
  }>,
  blocked: ReadonlyMap<ThreadId, string>,
): Record<string, string | number> => {
  const out = placed.filter(({ thread }) => blocked.has(thread.id));
  if (out.length === 0) return {};
  const [once, never] = [true, false].map((kept) =>
    out
      .filter(
        ({ thread, cwds }) =>
          cwds.some((cwd) => stops.keptOf(id, thread.id, cwd)?.commit !== undefined) === kept,
      )
      .slice(0, NAMED_MAX)
      .map(({ thread }) => thread.id)
      .join(" "),
  );
  return {
    ...(once ? { keptOnce: once } : {}),
    ...(never ? { neverKept: never } : {}),
    blockedArchived: out.filter(({ thread }) => thread.parked).length,
  };
};
