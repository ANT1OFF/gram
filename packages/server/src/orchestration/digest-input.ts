import {
  type OrchestrationDigest,
  serializeDigest,
  ThreadId,
  type UserInput,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import { createHash } from "node:crypto";
import { mergeIntentText } from "./merge-intent-text.ts";

/** By thread id, a hash of the words of a worker's row, as the orchestrator last took them. */
export type ToldWords = Readonly<Record<string, string>>;

const SERVERS_OWN: ReadonlySet<string> = new Set([
  "activity",
  "agent",
  "botOnHead",
  "checks",
  "compacting",
  "heldBy",
  "holdWaitsOn",
  "hostId",
  "lastTool",
  "machine",
  "mergeState",
  "nextStep",
  "overlapsWith",
  "packing",
  "project",
  "projectId",
  "requestId",
  "reviewDecision",
  "sharesWith",
  "state",
  "stateBase",
  "status",
  "threadId",
  "verdictOnHead",
]);

const wordsOfRow = (worker: WorkerLedgerEntry): string => {
  const words: Array<string> = [];
  const walk = (value: unknown, at: string) => {
    if (typeof value === "string") words.push(`${at}=${value}`);
    else if (typeof value === "object" && value !== null)
      for (const [key, field] of Object.entries(value))
        if (!SERVERS_OWN.has(key)) walk(field, `${at}.${key}`);
  };
  walk(worker, "");
  return createHash("sha256").update(JSON.stringify(words)).digest("base64url").slice(0, 22);
};

const threadsNamed = (told: unknown): ReadonlyArray<string> => {
  const found: Array<string> = [];
  JSON.stringify(told, (key, value: unknown) => {
    if (/threadId$/i.test(key) && typeof value === "string") found.push(value);
    return value;
  });
  return found;
};

/**
 * `digest` as the orchestrator takes it, and what it has been told once it did. It carries on the
 * words of the threads whose reports, questions or items on Waiting on you it tells of, and of each
 * worker whose row holds any word the orchestrator hasn't taken before (`told`). A row whose words
 * are the same brings nobody new, however its state, checks or cost moved. `more` are threads it
 * quotes without naming.
 */
export const digestInput = (
  digest: OrchestrationDigest,
  told: ToldWords = {},
  more: ReadonlyArray<ThreadId> = [],
): { readonly input: UserInput; readonly told: ToldWords } => {
  const { features, changes, quiet: _quiet, unchanged: _unchanged, ...rest } = digest;
  const from = new Set<string>([...threadsNamed(rest), ...more]);
  const next: Record<string, string> = {};
  for (const worker of features.flatMap((feature) => feature.workers)) {
    next[worker.threadId] = wordsOfRow(worker);
    if (told[worker.threadId] !== next[worker.threadId]) from.add(worker.threadId);
  }
  for (const { threadId } of changes) if (next[threadId] === undefined) from.add(threadId);
  return {
    input: {
      text: serializeDigest(digest, mergeIntentText),
      notice: digest,
      wordsFrom: [...from].map((id) => ThreadId.make(id)),
    },
    told: { ...told, ...next },
  };
};
