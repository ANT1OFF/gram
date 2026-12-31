import { randomUUID } from "node:crypto";
import { setTimeout as setTimer } from "node:timers";
import { setTimeout } from "node:timers/promises";
import { RecentWrites } from "./kept-recent.ts";
import type { KeptRow, KeptWrite } from "./kept-rows.ts";
import { LateMessages, type LateThread } from "./late-messages.ts";

/** `CAN_WAIT_HEADER` of the contracts, here so that this file needs none of Gram's packages. */
export const CAN_WAIT = "x-gram-can-wait";
const RENEW_MS = 10_000;
const BESIDE_WAITS_MS = 200;
const PATIENCE_MS = 300_000;
const ASK_AGAIN_MS = 10_000;
const ATTEMPT_MS = 15_000;
const LAST_LOOK_MS = 5_000;
const REPLACED_WITHIN_MS = 60_000;
const TIMES_BACK = 5;
const LAST_PIECE_MS = 120_000;
const PIECE_CHARACTERS = 8_000_000;

const fieldsOf = (answer: unknown): Record<string, unknown> => {
  if (typeof answer !== "object" || answer === null) throw new Error("The store's answer is empty");
  return { ...answer };
};

const leaseAnswer = (answer: unknown): { epoch: number; commits: number; lastHeldAt?: number } => {
  const { epoch, commits, lastHeldAt } = fieldsOf(answer);
  if (typeof epoch !== "number" || typeof commits !== "number")
    throw new Error("The store's lease was not understood");
  return { epoch, commits, ...(typeof lastHeldAt === "number" ? { lastHeldAt } : {}) };
};

/** `live`: some of its messages are not a closed thread's. `open`: one is still being written. */
export type StoredThread = LateThread & { readonly live: boolean; readonly open: boolean };
type KeptPage = KeptWrite & {
  readonly next?: unknown;
  readonly threads?: ReadonlyArray<StoredThread>;
};
const isPage = (answer: object): answer is KeptPage =>
  "rows" in answer &&
  Array.isArray(answer.rows) &&
  (!("schema" in answer) || Array.isArray(answer.schema)) &&
  (!("threads" in answer) || Array.isArray(answer.threads));

const pageAnswer = (answer: unknown): KeptPage => {
  const page = fieldsOf(answer);
  if (!isPage(page)) throw new Error("The store's page was not understood");
  return page;
};

const isPartOfOpenMessage = (row: KeptRow) => row.table === "message_progress";

const piecesOf = ({ schema, rows }: KeptWrite, size: number): ReadonlyArray<KeptWrite> => {
  const pieces: Array<{ schema?: NonNullable<KeptWrite["schema"]>; rows: Array<KeptRow> }> = [
    { ...(schema === undefined ? {} : { schema }), rows: [] },
  ];
  let filled = 0;
  for (const row of [
    ...rows.filter((each) => !isPartOfOpenMessage(each)),
    ...rows.filter(isPartOfOpenMessage),
  ]) {
    const length = JSON.stringify(row).length;
    if (filled > 0 && filled + length > size) {
      pieces.push({ rows: [] });
      filled = 0;
    }
    pieces.at(-1)?.rows.push(row);
    filled += length;
  }
  return pieces;
};

/** The store refused, and asking again won't help. */
export class KeptStoreRefused extends Error {
  override readonly name = "KeptStoreRefused";
}

export interface KeptStoreOptions {
  readonly url: string;
  /** The bearer to send, asked for each call. */
  readonly token: () => Promise<string | undefined>;
  /** How long one write is tried for: longer than a database takes to fail over. */
  readonly patienceMs?: number;
  /** How long to wait for the process before this one to let go, or for its hold to run out. */
  readonly takeWithinMs?: number;
  readonly attemptMs?: number;
  readonly renewMs?: number;
  /** Characters one request carries: a larger write goes in pieces, messages before open ones' parts. */
  readonly pieceSize?: number;
  /** Told once, when this process may no longer write: it is to stop. */
  readonly onLost: (reason: string) => void;
  readonly fetch?: typeof fetch;
}

/**
 * One process's hold on its state in the store, and its writes in order. A renewal, and rows kept
 * beside the database that nothing waits for, say they can wait (`CAN_WAIT`), so they wake no
 * deployment that sleeps. They go on being tried, and never end the process by failing: a write
 * that someone waits for does, after `patienceMs`.
 */
export class KeptStoreClient {
  readonly #options: KeptStoreOptions;
  readonly #owner = randomUUID();
  readonly #ending = new AbortController();
  #epoch = 0;
  #diedAt: number | undefined;
  #commits = 0;
  readonly #recent = new RecentWrites();
  #last: Promise<unknown> = Promise.resolve();
  #ended = false;
  readonly #beside = new Map<string, KeptRow>();
  readonly #besideThere = new Set<string>();
  #besideTimer: NodeJS.Timeout | undefined;
  #late = new LateMessages([], async function* () {});
  #waitedFor = 0;
  #hurry = new AbortController();

  constructor(options: KeptStoreOptions) {
    this.#options = options;
  }

  async #post(
    path: string,
    body: string,
    attemptMs = this.#options.attemptMs ?? ATTEMPT_MS,
    canWait = false,
  ): Promise<unknown> {
    const { url } = this.#options;
    const token = await this.#options.token();
    const response = await (this.#options.fetch ?? fetch)(new URL(path, url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(canWait ? { [CAN_WAIT]: "1" } : {}),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(attemptMs),
    });
    if (response.ok) return response.json();
    await response.body?.cancel();
    const message = `The store answered ${response.status}`;
    throw [400, 404, 405, 409, 413].includes(response.status)
      ? new KeptStoreRefused(message)
      : new Error(message);
  }

  async #patiently(
    path: string,
    body: unknown,
    withinMs: number,
    {
      refusedForMs = 0,
      attemptMs,
      unlessWaitedFor = false,
    }: { refusedForMs?: number; attemptMs?: number; unlessWaitedFor?: boolean } = {},
  ) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const nobodyWaits = () => unlessWaitedFor && this.#waitedFor === 0;
    while (nobodyWaits()) {
      try {
        return await this.#post(path, text, attemptMs, true);
      } catch (error) {
        if (error instanceof KeptStoreRefused) throw error;
        const again = this.#options.renewMs ?? ASK_AGAIN_MS;
        await setTimeout(again, undefined, { signal: this.#hurry.signal, ref: false }).catch(
          () => undefined,
        );
      }
    }
    const from = Date.now();
    for (let wait = 100; ; wait = Math.min(wait * 2, 2_000)) {
      try {
        return await this.#post(path, text, attemptMs);
      } catch (error) {
        const patience =
          error instanceof KeptStoreRefused ? Math.min(refusedForMs, withinMs) : withinMs;
        if (Date.now() + wait > from + patience) throw error;
        await setTimeout(wait);
      }
    }
  }

  /** Takes the state for this process, waiting for the one before it to let go. */
  async take(): Promise<void> {
    const { takeWithinMs = 90_000 } = this.#options;
    const answer = await this.#patiently("/lease", { owner: this.#owner }, takeWithinMs, {
      refusedForMs: takeWithinMs,
    });
    const lease = leaseAnswer(answer);
    this.#epoch = lease.epoch;
    this.#commits = lease.commits;
    this.#diedAt = lease.lastHeldAt;
    void this.#renew();
  }

  async #renew(): Promise<void> {
    const { signal } = this.#ending;
    const holder = JSON.stringify({ owner: this.#owner, epoch: this.#epoch });
    while (!signal.aborted) {
      try {
        await setTimeout(this.#options.renewMs ?? RENEW_MS, undefined, { signal, ref: false });
        const { commits } = fieldsOf(await this.#post("/lease/renew", holder, undefined, true));
        if (typeof commits !== "number") continue;
        if (commits < this.#commits) void this.#sendAgainAfterTheLast();
        else this.#recent.forgetOld();
      } catch (error) {
        if (error instanceof KeptStoreRefused) return this.lose("another process holds the state");
      }
    }
  }

  #sendAgainAfterTheLast(): Promise<void> {
    const sent = this.#last
      .then(() => (this.#ended ? undefined : this.#sendAgain(true)))
      .catch((error: unknown) => this.lose(error instanceof Error ? error.message : String(error)));
    this.#last = sent;
    return sent;
  }

  async #sendAgain(unlessWaitedFor: boolean, patience = this.#patienceMs): Promise<void> {
    const holder = { owner: this.#owner, epoch: this.#epoch };
    for (let round = 0; round < TIMES_BACK; round += 1) {
      const { commits } = fieldsOf(
        await this.#patiently("/lease/renew", holder, patience, { unlessWaitedFor }),
      );
      if (typeof commits !== "number" || commits >= this.#commits) return;
      const missing = this.#recent.after(commits);
      if (missing === undefined)
        throw new KeptStoreRefused("The store went back further than this process remembers");
      if (await this.#sendInOrder(missing, unlessWaitedFor, patience)) return;
    }
    throw new KeptStoreRefused("The store keeps going back");
  }

  async #sendInOrder(
    missing: ReadonlyArray<{ readonly body: string }>,
    unlessWaitedFor: boolean,
    patience: number,
  ): Promise<boolean> {
    for (const { body } of missing) {
      const { written } = fieldsOf(
        await this.#patiently("/write", body, patience + LAST_PIECE_MS, {
          attemptMs: LAST_PIECE_MS,
          unlessWaitedFor,
        }),
      );
      if (written === "gap") return false;
      if (written !== "applied" && written !== "already")
        throw new KeptStoreRefused(`A write sent again was refused (${String(written)})`);
    }
    return true;
  }

  /** Rises each time a process takes the state, and never goes back. */
  get epoch(): number {
    return this.#epoch;
  }

  /** When the process before this one was last heard of, if it died with the state in its hands. */
  get diedAt(): number | undefined {
    return this.#diedAt;
  }

  /** Resolves once everything given to be kept so far is, and rejects when that failed. */
  settled(): Promise<void> {
    return this.save({ rows: [] });
  }

  /**
   * Keeps rows that are no table of the database: with the next write, or by themselves soon. Only
   * the last state of each goes, and none for one that came and went in between.
   */
  saveBeside(rows: ReadonlyArray<KeptRow>): void {
    if (this.#ended) return;
    for (const row of rows) {
      const at = JSON.stringify([row.table, row.key]);
      if (row.row === null && !this.#besideThere.has(at)) this.#beside.delete(at);
      else this.#beside.set(at, row);
    }
    if (this.#beside.size === 0) return;
    this.#besideTimer ??= setTimer(() => void this.#flush(), BESIDE_WAITS_MS);
  }

  async #flush(): Promise<void> {
    this.#besideTimer = undefined;
    if (this.#beside.size > 0) await this.#save({ rows: [] }, true).catch(() => undefined);
  }

  #takeBeside(): ReadonlyArray<KeptRow> {
    clearTimeout(this.#besideTimer);
    this.#besideTimer = undefined;
    const rows = [...this.#beside.values()];
    for (const [at, { row }] of this.#beside)
      if (row === null) this.#besideThere.delete(at);
      else this.#besideThere.add(at);
    this.#beside.clear();
    return rows;
  }

  /** The rows a load found, which are to be deleted when they go. */
  foundBeside(rows: ReadonlyArray<KeptRow>): void {
    for (const { table, key } of rows) this.#besideThere.add(JSON.stringify([table, key]));
  }

  get #patienceMs(): number {
    return this.#options.patienceMs ?? PATIENCE_MS;
  }

  /**
   * One page. A store that is being replaced has some processes that leave messages out and some that
   * refuse to: once one has, a refusal can be one of the others answering, and is asked again for
   * as long as such a change takes.
   */
  async #page(request: object, isKnown = false): Promise<KeptPage> {
    return pageAnswer(
      await this.#patiently("/load", request, this.#patienceMs, {
        refusedForMs: isKnown ? REPLACED_WITHIN_MS : 0,
      }),
    );
  }

  async *#messagesOf(threads: ReadonlyArray<string>): AsyncGenerator<KeptWrite> {
    if (threads.length === 0) return;
    let cursor: unknown;
    do {
      const { next, rows } = await this.#page({ threads, cursor }, true);
      yield { rows };
      cursor = next;
    } while (cursor !== undefined);
  }

  /** The messages the last `pages` left out. */
  get late(): LateMessages {
    return this.#late;
  }

  /**
   * Everything the store holds, a page at a time. Asked at the end of all that isn't a message,
   * `mayBeLate` says whether the messages of a thread with none left open can wait in `late`.
   */
  async *pages(
    mayBeLate: (thread: StoredThread) => boolean = () => false,
  ): AsyncGenerator<KeptWrite> {
    let apart: { apart?: true } = { apart: true };
    let first = await this.#page(apart).catch((error: unknown) => {
      if (!(error instanceof KeptStoreRefused)) throw error;
      apart = {};
      return this.#page({});
    });
    for (;;) {
      const { next, threads, ...page } = first;
      yield page;
      if (threads !== undefined) {
        const late = threads.filter((thread) => !thread.open && mayBeLate(thread));
        const now = threads.filter((thread) => !late.includes(thread));
        yield* this.#messagesOf(now.map(({ id }) => id));
        this.#late = new LateMessages(late, (ids) => this.#messagesOf(ids));
      }
      if (next === undefined) return;
      first = await this.#page({ ...apart, cursor: next }, apart.apart);
    }
  }

  /** Nothing is written after this, and the process is told to stop. */
  lose(reason: string): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#ending.abort();
    this.#options.onLost(reason);
  }

  /**
   * Resolves once the store has the write, and not before. Writes go one after another, and one whose
   * answer was lost is sent again under its number. None follows one that failed.
   */
  async save(write: KeptWrite): Promise<void> {
    this.#waitedFor += 1;
    this.#hurry.abort();
    try {
      await this.#save(write, false);
    } finally {
      this.#waitedFor -= 1;
      if (this.#waitedFor === 0) this.#hurry = new AbortController();
    }
  }

  #save(write: KeptWrite, unlessWaitedFor: boolean): Promise<void> {
    const saved = this.#last.then(async () => {
      if (this.#ended) throw new KeptStoreRefused("This process no longer holds the state");
      try {
        const beside = this.#takeBeside();
        const whole = { ...write, rows: [...write.rows, ...beside] };
        if (whole.schema === undefined && whole.rows.length === 0) return;
        const pieces = piecesOf(whole, this.#options.pieceSize ?? PIECE_CHARACTERS);
        for (const [at, piece] of pieces.entries()) {
          const number = this.#commits + 1;
          const unfinished = at < pieces.length - 1;
          const isLastOfMany = pieces.length > 1 && !unfinished;
          const holder = { owner: this.#owner, epoch: this.#epoch };
          const body = JSON.stringify({ ...holder, number, write: piece, unfinished });
          const send = async () =>
            fieldsOf(
              await this.#patiently(
                "/write",
                body,
                this.#patienceMs + (isLastOfMany ? LAST_PIECE_MS : 0),
                { unlessWaitedFor, ...(isLastOfMany ? { attemptMs: LAST_PIECE_MS } : {}) },
              ),
            );
          let { written } = await send();
          for (let round = 0; written === "gap" && round < TIMES_BACK; round += 1) {
            await this.#sendAgain(unlessWaitedFor);
            ({ written } = await send());
          }
          if (written !== "applied" && written !== "already")
            throw new KeptStoreRefused(`A write was refused (${String(written)})`);
          this.#commits = number;
          this.#recent.add(number, body);
        }
      } catch (error) {
        this.lose(error instanceof Error ? error.message : "a write failed");
        throw error;
      }
    });
    this.#last = saved.catch(() => undefined);
    return saved;
  }

  /** Lets the state go once every write is in. */
  async release(): Promise<void> {
    await this.settled().catch(() => undefined);
    if (this.#ended) return;
    this.#ending.abort();
    const looked = this.#last.then(async () => {
      if (this.#ended) return false;
      await this.#sendAgain(false, LAST_LOOK_MS).catch(() => undefined);
      this.#ended = true;
      return true;
    });
    this.#last = looked;
    if (!(await looked)) return;
    await this.#post(
      "/lease/release",
      JSON.stringify({ owner: this.#owner, epoch: this.#epoch }),
    ).catch(() => undefined);
  }
}
