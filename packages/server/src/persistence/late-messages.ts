import type { KeptWrite } from "./kept-rows.ts";

/** A thread whose messages are still only in the store. */
export interface LateThread {
  readonly id: string;
  readonly messages: number;
  /** Some of them are a closed thread's. */
  readonly closed: boolean;
}

const BATCH_MESSAGES = 1_000;

const REACHES_MESSAGES =
  /\b(?:FROM|JOIN|INTO|UPDATE)\s+"?(?:messages|closed_messages|message_progress|message_parts|message_search|thread_messages)\b|\bDELETE\s+FROM\s+"?threads\b/i;

const idsIn = (
  values: ReadonlyArray<unknown>,
  isOne: (id: string) => boolean,
): ReadonlyArray<string> => {
  const found = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (isOne(value)) found.add(value);
    else if (value.startsWith('["'))
      try {
        const listed: unknown = JSON.parse(value);
        if (Array.isArray(listed)) for (const id of idsIn(listed, isOne)) found.add(id);
      } catch (_notAList) {}
  }
  return [...found];
};

/**
 * The threads whose messages have yet to be loaded into the database made for this start. The writer
 * (`writer-worker.ts`) asks before each statement and loads what it needs first, on the same
 * connection, inside a transaction too, so no statement finds a thread empty that isn't. A
 * statement is taken to need every thread, unless its caller says that it names its own
 * (`namingThreads`). Deleting a thread reaches its messages too, by a cascade.
 *
 * A thread waits until its last page is in, so part of one may be there: nothing reads or changes
 * it, and a page put in again adds nothing. What a transaction finds deleted of a waiting thread
 * only went with a load that was undone, and is not kept.
 */
export class LateMessages {
  readonly #waiting: Map<string, LateThread>;
  /** The messages of some threads, a page at a time. */
  readonly read: (ids: ReadonlyArray<string>) => AsyncIterable<KeptWrite>;
  #uncommitted: Array<LateThread> = [];
  readonly #savepoints = new Map<string, number>();

  constructor(
    threads: ReadonlyArray<LateThread>,
    read: (ids: ReadonlyArray<string>) => AsyncIterable<KeptWrite>,
  ) {
    this.#waiting = new Map(threads.map((thread) => [thread.id, thread]));
    this.read = read;
  }

  /** Everything is here for good. */
  get done(): boolean {
    return this.#waiting.size === 0 && this.#uncommitted.length === 0;
  }

  get waiting(): ReadonlyArray<LateThread> {
    return [...this.#waiting.values()];
  }

  /** Loaded in the transaction under way, and to be loaded again if that is undone. */
  get uncommitted(): ReadonlyArray<LateThread> {
    return this.#uncommitted;
  }

  /** Those of `values` still to be loaded: thread ids, and JSON arrays of them. */
  among(values: ReadonlyArray<unknown>): ReadonlyArray<string> {
    return idsIn(values, (id) => this.#waiting.has(id));
  }

  /** Some of `values` were loaded in the transaction under way. */
  isUncommitted(values: ReadonlyArray<unknown>): boolean {
    const loaded = new Set(this.#uncommitted.map(({ id }) => id));
    return loaded.size > 0 && idsIn(values, (id) => loaded.has(id)).length > 0;
  }

  /** What `sql` with `params` needs that isn't here yet. */
  neededBy(sql: string, params: ReadonlyArray<unknown>, named: boolean): ReadonlyArray<string> {
    if (this.#waiting.size === 0 || !REACHES_MESSAGES.test(sql)) return [];
    return named ? this.among(params) : [...this.#waiting.keys()];
  }

  /** `ids` in groups worth one read each. */
  batches(ids: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> {
    const batches: Array<Array<string>> = [];
    let room = 0;
    for (const id of ids) {
      const messages = this.#waiting.get(id)?.messages;
      if (messages === undefined) continue;
      if (batches.length === 0 || messages > room) {
        batches.push([]);
        room = BATCH_MESSAGES;
      }
      batches.at(-1)?.push(id);
      room -= messages;
    }
    return batches;
  }

  isWaiting(id: string): boolean {
    return this.#waiting.has(id);
  }

  /** `sql` reads messages while a transaction that loaded some is under way, so only it sees them. */
  mayMiss(sql: string): boolean {
    return this.uncommitted.length > 0 && REACHES_MESSAGES.test(sql);
  }

  /** `ids` are in the database, though until a transaction under way commits they can be undone. */
  filled(ids: ReadonlyArray<string>, inTransaction: boolean): void {
    for (const id of ids) {
      const thread = this.#waiting.get(id);
      if (thread === undefined) continue;
      this.#waiting.delete(id);
      if (inTransaction) this.#uncommitted.push(thread);
    }
  }

  /** Follows a transaction: what one that is undone had loaded is to be loaded again. */
  ran(sql: string, failed: boolean): void {
    const savepoint = /^\s*SAVEPOINT\s+(\S+)/i.exec(sql)?.[1];
    if (savepoint !== undefined) this.#savepoints.set(savepoint, this.#uncommitted.length);
    const undone = /^\s*ROLLBACK(?:\s+TO(?:\s+SAVEPOINT)?\s+(\S+))?/i.exec(sql);
    if (undone !== null) {
      const from = undone[1] === undefined ? 0 : (this.#savepoints.get(undone[1]) ?? 0);
      for (const thread of this.#uncommitted.splice(from)) this.#waiting.set(thread.id, thread);
    }
    if (!failed && /^\s*(?:COMMIT|BEGIN)\b/i.test(sql)) {
      this.#uncommitted = [];
      this.#savepoints.clear();
    }
  }
}
