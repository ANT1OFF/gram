import type { ThreadId, ThreadSearchResult, WorkspaceId } from "@gram/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { HelperStore } from "../helper/store.ts";
import type { OldOutputRows } from "../outputs/old-outputs.ts";
import type { OutputRows } from "../outputs/workspace-outputs.ts";
import type { SqlError } from "../platform/unstable.ts";
import type { SharedLog } from "../shared/shared-log.ts";
import type { LimitHistoryRows } from "../usage/limit-history.ts";
import type { SearchInput, TranscriptSearchInput, TranscriptSearchHit } from "./search.ts";

/** Records a module keeps whole under its own key, as text only it reads. */
export interface KeyedRecords {
  readonly all: Effect.Effect<ReadonlyArray<{ readonly key: string; readonly data: string }>>;
  readonly put: (key: string, data: string) => Effect.Effect<void>;
  readonly remove: (key: string) => Effect.Effect<void>;
}

/**
 * The rest of the store's port, beside `ThreadStore`: what the server's other modules keep. No
 * module outside `persistence/` sends a statement of its own, so a second kind of store implements
 * these two and nothing else. `persistence/sqlite-records.ts` keeps them in Gram's database.
 */
export interface ServerRecordsShape {
  readonly checks: KeyedRecords;
  readonly freezes: KeyedRecords;
  readonly limits: KeyedRecords;
  readonly limitHistory: LimitHistoryRows;
  /** The install's key for account pseudonyms, which is `fresh` when there was none. */
  readonly accountKey: (fresh: string) => Effect.Effect<string | undefined>;
  readonly sharedLog: SharedLog;
  readonly helper: HelperStore;
  readonly outputs: OutputRows;
  readonly oldOutputs: OldOutputRows;
  readonly search: {
    /**
     * Threads whose title matches but whose messages don't, then message hits, best first. The
     * caller checks that a scoped thread exists.
     */
    readonly threads: (input: SearchInput) => Effect.Effect<ThreadSearchResult>;
    /** The messages of one workspace's threads that match; the caller scrubs what it returns. */
    readonly transcripts: (input: TranscriptSearchInput) => Effect.Effect<{
      readonly hits: ReadonlyArray<TranscriptSearchHit>;
      readonly truncated: boolean;
    }>;
  };
  /** Automatic merges withdrawn from workers, by the feed revision each was withdrawn at. */
  readonly withdrawals: {
    /** The latest feed revision taken. */
    readonly revision: Effect.Effect<number>;
    readonly since: (revision: number) => Effect.Effect<
      ReadonlyArray<{
        readonly worker: ThreadId;
        readonly workspace: WorkspaceId;
        readonly revision: number;
      }>,
      SqlError
    >;
  };
}

export class ServerRecords extends Context.Service<ServerRecords, ServerRecordsShape>()(
  "@gram/server/ServerRecords",
) {}
