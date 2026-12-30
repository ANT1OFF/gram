import {
  type OrchestrationDigest,
  serializeDigest,
  type ThreadId,
  type UserInput,
  type WorkerLedgerEntry,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { carrying, ofThread, type WordsSource } from "../persistence/words-sources.ts";
import { featureText, groupText, type TextKey } from "../persistence/workspace-texts.ts";
import { mergeIntentText } from "./merge-intent-text.ts";

/**
 * By thread id, a hash of the words of a worker's row, as the orchestrator last took them, and by
 * `act:` and a source the mark of its last change to the workspace (`ThreadStore.workspaceActs`).
 */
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

const featuresAndGroupsNamed = (told: OrchestrationDigest): ReadonlySet<TextKey> => {
  const found = new Set<TextKey>();
  JSON.stringify(told, (key, value: unknown) => {
    if (key === "feature" && typeof value === "string") found.add(featureText(value));
    if (key === "group" && typeof value === "string") found.add(groupText(value));
    if (key === "features" && Array.isArray(value))
      for (const each of value) if (typeof each === "string") found.add(featureText(each));
    return value;
  });
  return found;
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
 * are the same brings nobody new, however its state, checks or cost moved.
 *
 * What people put in the workspace itself it carries on in two ways. It names everyone who changed the
 * workspace since the digest the orchestrator took last (`acts`), and a `boot`, which tells a fresh
 * session everything, everyone who ever did. And `more` are whose words else it brings (`tellDigest`).
 * What the agent of `to`, the orchestrator it is for, set itself isn't told as anybody's (`ofOwn`).
 */
export const digestInput = (
  digest: OrchestrationDigest,
  told: ToldWords = {},
  more: ReadonlyArray<WordsSource> = [],
  acts: Readonly<Record<WordsSource, string>> = {},
  to?: ThreadId,
): { readonly input: UserInput; readonly told: ToldWords } => {
  const { features, changes, quiet: _quiet, unchanged: _unchanged, ...rest } = digest;
  const from = new Set(threadsNamed(rest));
  const next: Record<string, string> = {};
  const sources = new Set(more);
  for (const [source, act] of Object.entries(acts)) {
    next[`act:${source}`] = act;
    if (digest.variant === "boot" || told[`act:${source}`] !== act) sources.add(source);
  }
  for (const worker of features.flatMap((feature) => feature.workers)) {
    next[worker.threadId] = wordsOfRow(worker);
    if (told[worker.threadId] !== next[worker.threadId]) from.add(worker.threadId);
  }
  for (const { threadId } of changes) if (next[threadId] === undefined) from.add(threadId);
  return {
    input: {
      text: serializeDigest(digest, mergeIntentText),
      notice: digest,
      ...carrying([...[...from].map(ofThread), ...sources], to),
    },
    told: { ...told, ...next },
  };
};

/**
 * `digestInput` for what goes to an orchestrator: with everyone who wrote a text of the workspace's
 * that it tells of, changed or not. That is each feature and group in it, by name, plan and note, and
 * for a `boot` every text there is. A note in it says for itself which texts it tells (`tellNotes`).
 */
export const tellDigest = (
  store: Pick<ThreadStoreShape, "textWriters" | "workspaceActs">,
  state: WorkspaceState,
  digest: OrchestrationDigest,
  told: ToldWords = {},
  more: ReadonlyArray<WordsSource> = [],
): Effect.Effect<ReturnType<typeof digestInput>> =>
  Effect.gen(function* () {
    const writers = yield* store.textWriters(
      state,
      digest.variant === "boot" ? "all" : featuresAndGroupsNamed(digest),
    );
    const acts = yield* store.workspaceActs(state.workspace.id);
    return digestInput(
      digest,
      told,
      [...more, ...writers],
      acts,
      state.workspace.orchestratorThreadId,
    );
  });
