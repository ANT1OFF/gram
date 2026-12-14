import { hostOf, LOCAL_HOST_ID, type HostId, type Thread, type ThreadId } from "@gram/contracts";
import { canonicalizeOrOwned } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ProcessRoots } from "../ports/roots.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const pathsOfOthers = (rows: readonly Thread[], id: ThreadId, host: HostId) =>
  rows.flatMap((row) =>
    row.id === id
      ? []
      : [row.checkout, row.currentCheckout, ...(row.extraCheckouts ?? [])].flatMap((c) =>
          c && hostOf(c) === host ? [c.path] : [],
        ),
  );

export const jobOwnership = Effect.gen(function* () {
  const roots = Option.getOrUndefined(yield* Effect.serviceOption(ProcessRoots));
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const otherCheckouts = (id: ThreadId, host: HostId) =>
    Effect.map(store.listThreads, (rows) => pathsOfOthers(rows, id, host));
  const adoptionScope = (id: ThreadId) =>
    Effect.gen(function* () {
      const own = new Set<number>();
      const excluded = new Set<number>();
      const terminals = roots === undefined ? [] : yield* roots.all;
      for (const [owner, pid] of [...(yield* runtimes.processIds), ...terminals])
        (owner === id ? own : excluded).add(pid);
      const rows = yield* store.listThreads;
      for (const row of rows) {
        for (const job of row.jobs ?? [])
          if (
            job.state === "running" &&
            job.pid !== undefined &&
            (job.hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID
          )
            excluded.add(job.pid);
      }
      return {
        own,
        excluded,
        otherCheckouts: pathsOfOthers(rows, id, LOCAL_HOST_ID).map(canonicalizeOrOwned),
      };
    });
  return { adoptionScope, otherCheckouts };
});
