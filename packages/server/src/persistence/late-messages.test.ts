import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LateMessages } from "./late-messages.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** How the statements of each file on messages have the ones they need (`late-loading.ts`). */
const READS_MESSAGES = {
  "persistence/boot-cleanup.ts": "loads the closed threads that are gone, and names them",
  "persistence/message-progress.ts": "named by the store's operations",
  "persistence/message-texts.ts": "named by the store's operations",
  "persistence/migrations.ts": "everything is loaded before a migration",
  "persistence/old-output-rows.ts": "runs only where every message is here",
  "persistence/search-catch-up.ts": "about messages already here",
  "persistence/search-schema.ts": "triggers, and what a migration runs",
  "persistence/search.ts": "loads one thread's, one workspace's or everything",
  "persistence/thread-store.ts": "its operations name their threads",
  "persistence/thread-words.ts": "names its thread",
  "persistence/usage-rows.ts": "loads the threads with a turn in the period",
};
const TABLES =
  "(?:messages|closed_messages|message_progress|message_parts|message_search|thread_messages)";
const REACHES = new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)\\s+"?${TABLES}\\b`);
const UNSEEN = new RegExp(
  `\\bFROM\\s+[\\w."]+(?:\\s+(?:AS\\s+)?\\w+)?\\s*,\\s*"?${TABLES}\\b`,
  "i",
);
const NOT_PRODUCT = /\.test\.ts$|testing\.ts$|test-utils\.ts$|-fixture\.ts$|^perf\//;

const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => path.endsWith(".ts") && !NOT_PRODUCT.test(path))
  .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

const late = (threads: Record<string, number>) =>
  new LateMessages(
    Object.entries(threads).map(([id, messages]) => ({ id, messages, closed: false })),
    async function* () {},
  );
const waitingIn = (messages: LateMessages) => messages.waiting.map(({ id }) => id);

describe("messages that load when first used", () => {
  it("are read only where it is known how they get loaded: name the threads, or load them all", () => {
    const found = sources.filter(({ text }) => REACHES.test(text)).map(({ path }) => path);
    expect(found.toSorted()).toEqual(Object.keys(READS_MESSAGES).toSorted());
  });

  it("are never read by a join the writer can't see", () => {
    expect(sources.filter(({ text }) => UNSEEN.test(text)).map(({ path }) => path)).toEqual([]);
  });

  it("are needed from every thread, unless the statement names its own", () => {
    const messages = late({ a: 1, b: 1, c: 1 });
    const read = "SELECT * FROM messages WHERE thread_id = ?";
    expect(messages.neededBy(read, ["a"], false)).toEqual(["a", "b", "c"]);
    expect(messages.neededBy(read, ["a"], true)).toEqual(["a"]);
    expect(messages.neededBy(read, ['["b","x","c"]', 4, null], true)).toEqual(["b", "c"]);
    expect(messages.neededBy('delete from "threads" where id = ?', ["b"], true)).toEqual(["b"]);
    expect(messages.neededBy("SELECT * FROM threads", ["a"], false)).toEqual([]);
  });

  it("are read in groups, a large thread by itself", () => {
    const messages = late({ a: 400, b: 500, c: 200, d: 5_000, e: 1 });
    expect(messages.batches(["a", "b", "c", "d", "e", "x"])).toEqual([
      ["a", "b"],
      ["c"],
      ["d"],
      ["e"],
    ]);
  });

  it("wait again when what loaded them is undone, and not once it is kept", () => {
    const messages = late({ a: 1, b: 1, c: 1 });
    messages.ran("BEGIN", false);
    messages.filled(["a"], true);
    messages.ran("SAVEPOINT s1", false);
    messages.filled(["b"], true);
    messages.ran("ROLLBACK TO SAVEPOINT s1", false);
    expect(waitingIn(messages).toSorted()).toEqual(["b", "c"]);
    messages.ran("COMMIT", true);
    messages.ran("ROLLBACK", false);
    expect(waitingIn(messages).toSorted()).toEqual(["a", "b", "c"]);
    messages.filled(["a", "b", "c"], true);
    expect(messages.done).toBe(false);
    messages.ran("COMMIT", false);
    messages.ran("ROLLBACK", false);
    expect(messages.done).toBe(true);
  });
});
