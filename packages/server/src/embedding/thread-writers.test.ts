// Whether another person wrote in a thread, or in any thread on a machine, as the platform in front
// asks it: yes wherever it can't be told.
import { describe, expect, it } from "@effect/vitest";
import { CLOSED_THREADS_LIMIT, type HostId, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SqlClient } from "../platform/unstable.ts";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { EmbedInbound, type EmbedHandler } from "./inbound.ts";
import { ThreadWritersInboundLive } from "./thread-writers.ts";

const HERE = "ada-1" as ThreadId;
const BESIDE = "ada-2" as ThreadId;
const MACHINE = "machine-1";
const WROTE = { status: 200, body: { othersWrote: true, why: "wrote" } };
const UNTOLD = { status: 200, body: { othersWrote: true, why: "untold" } };
const NOBODY_ELSE = { status: 200, body: { othersWrote: false } };

const make = (id: ThreadId, hostId = MACHINE, more: Partial<Thread> = {}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
    yield* store.insertThread({
      id,
      projectId: project.id,
      title: "words",
      userNamed: false,
      model: { agent: "claude", model: "opus" },
      mode: "default",
      checkout: { kind: "main", path: "/work/repo", hostId: hostId as HostId },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 1,
      lastActivityAt: 1,
      ...more,
    } as unknown as Thread);
    yield* store.addThreadWords(id, { people: ["ada"], outside: [undefined, "slack:U7"] });
  });

type Ask = (body: Record<string, unknown>) => ReturnType<EmbedHandler>;

const asked = <A, E>(test: (ask: Ask) => Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const handlers = new Map<string, EmbedHandler>();
    yield* Layer.build(
      ThreadWritersInboundLive.pipe(
        Layer.provide(
          Layer.succeed(EmbedInbound, {
            route: (method, name, handler) =>
              Effect.sync(() => void handlers.set(`${method} ${name}`, handler)),
            respond: () => Effect.succeed(undefined),
          }),
        ),
      ),
    );
    return yield* test((body) => handlers.get("POST thread-writers")!({ person: "ada", ...body }));
  }).pipe(Effect.scoped, Effect.provide(clonedTestStore.pipe(Layer.orDie)));

describe("whether another person wrote", () => {
  it.effect("in a thread: only somebody signed in who wrote there, or what can't be told", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        yield* make(BESIDE);
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        expect(yield* ask({ threadId: HERE })).toEqual(NOBODY_ELSE);
        expect(yield* ask({ threadId: HERE, person: "bo" })).toEqual(WROTE);
        expect(yield* ask({ threadId: BESIDE })).toEqual(WROTE);
        yield* store.addThreadWords(HERE, { people: [undefined] });
        expect(yield* ask({ threadId: HERE })).toEqual(UNTOLD);
        yield* store.addThreadWords(HERE, { people: ["bo"] });
        expect(yield* ask({ threadId: HERE })).toEqual(WROTE);
      }),
    ),
  );

  it.effect("in a thread that isn't there, or on a machine with none: it can't be told", () =>
    asked((ask) =>
      Effect.gen(function* () {
        yield* make(HERE);
        expect(yield* ask({ threadId: "gone" })).toEqual(UNTOLD);
        expect(yield* ask({ machineId: "machine-2" })).toEqual(UNTOLD);
      }),
    ),
  );

  it.effect("on a machine: in any thread placed there, archived and closed ones too", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        yield* make(BESIDE);
        yield* make("elsewhere" as ThreadId, "machine-2");
        yield* store.addThreadWords("elsewhere" as ThreadId, { people: ["bo"] });
        expect(yield* ask({ machineId: MACHINE })).toEqual(NOBODY_ELSE);

        yield* store.addThreadWords(HERE, { people: [undefined] });
        expect(yield* ask({ machineId: MACHINE })).toEqual(UNTOLD);
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        expect(yield* ask({ machineId: MACHINE })).toEqual(WROTE);
        yield* store.closeThread(BESIDE, 2);
        expect(yield* ask({ machineId: MACHINE })).toEqual(WROTE);
        yield* store.eraseClosed(BESIDE);
        expect(yield* ask({ machineId: MACHINE })).toEqual(UNTOLD);
      }),
    ),
  );

  it.effect("on a machine that started afresh: not in threads closed before that", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        yield* make(HERE);
        for (const [id, at] of [
          ["old-bo", 100],
          ["old-broken", 200],
        ] as const) {
          yield* make(id as ThreadId);
          yield* store.addThreadWords(id as ThreadId, { people: ["bo"] });
          yield* store.closeThread(id as ThreadId, at);
        }
        yield* sql`UPDATE closed_threads SET data = '{' WHERE thread_id = 'old-broken'`;
        expect(yield* ask({ machineId: MACHINE })).toEqual(UNTOLD);
        expect(yield* ask({ machineId: MACHINE, startedAt: 200 })).toEqual(UNTOLD);
        expect(yield* ask({ machineId: MACHINE, startedAt: 201 })).toEqual(NOBODY_ELSE);
        yield* sql`DELETE FROM closed_threads WHERE thread_id = 'old-broken'`;
        expect(yield* ask({ machineId: MACHINE, startedAt: 100 })).toEqual(WROTE);
        expect(yield* ask({ machineId: MACHINE, startedAt: 101 })).toEqual(NOBODY_ELSE);
        // One that is open counts, however long it has rested.
        yield* make(BESIDE);
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        expect(yield* ask({ machineId: MACHINE, startedAt: Number.MAX_SAFE_INTEGER })).toEqual(
          WROTE,
        );
      }),
    ),
  );

  it.effect("on a machine while a thread closed since it started may be forgotten", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        yield* make(BESIDE);
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        yield* store.closeThread(BESIDE, 100);
        for (let i = 1; i < CLOSED_THREADS_LIMIT; i++) {
          yield* make(`more-${i}` as ThreadId, "machine-2");
          yield* store.closeThread(`more-${i}` as ThreadId, 100 + i);
        }
        // The list is full and none on it is from before: one more may have been there.
        expect(yield* ask({ machineId: MACHINE, startedAt: 100 })).toEqual(UNTOLD);
        expect(yield* ask({ machineId: MACHINE, startedAt: 101 })).toEqual(NOBODY_ELSE);
        // One more, and the colleague's is gone from the list for good.
        yield* make("last" as ThreadId, "machine-2");
        yield* store.closeThread("last" as ThreadId, 200);
        for (const startedAt of [undefined, 100, 101])
          expect(yield* ask({ machineId: MACHINE, startedAt })).toEqual(UNTOLD);
        expect(yield* ask({ machineId: MACHINE, startedAt: 102 })).toEqual(NOBODY_ELSE);
        expect(yield* ask({ threadId: HERE })).toEqual(NOBODY_ELSE);
      }),
    ),
  );

  it.effect("on a machine where it keeps a folder, though it works somewhere else now", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        const elsewhere = { kind: "main", path: "/other", hostId: "machine-2" as HostId } as const;
        yield* make(BESIDE, MACHINE, { currentCheckout: elsewhere });
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        expect(yield* ask({ machineId: MACHINE })).toEqual(WROTE);
        expect(yield* ask({ machineId: "machine-2" })).toEqual(WROTE);
      }),
    ),
  );

  it.effect("on a machine: by a memory update that runs there without a folder there", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        yield* make(BESIDE, "machine-2", { dreamHost: MACHINE as HostId });
        yield* store.addThreadWords(BESIDE, { people: ["bo"] });
        expect(yield* ask({ machineId: MACHINE })).toEqual(WROTE);
      }),
    ),
  );

  it.effect("on a machine while a closed thread there is being reopened", () =>
    asked((ask) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(HERE);
        for (const take of [store.takeNewestClosed, store.takeClosed(BESIDE)]) {
          yield* make(BESIDE);
          yield* store.addThreadWords(BESIDE, { people: ["bo"] });
          yield* store.closeThread(BESIDE, 2);
          const taken = yield* take;
          expect(yield* store.listClosed).toEqual([]);
          expect(yield* ask({ machineId: MACHINE })).toEqual(WROTE);
          yield* store.rememberClosed(taken!.closed.thread, 2, []);
          yield* store.eraseClosed(BESIDE);
          expect(yield* ask({ machineId: MACHINE })).toEqual(NOBODY_ELSE);
        }
      }),
    ),
  );

  it.effect.each(["open", "archived", "closed"] as const)(
    "on a machine where a thread's row can't be read, it being %s: it can't be told",
    (state) =>
      asked((ask) =>
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          yield* make(HERE);
          yield* make(BESIDE, MACHINE, { parked: state === "archived" });
          yield* store.addThreadWords(BESIDE, { people: ["bo"] });
          if (state === "closed") {
            yield* store.closeThread(BESIDE, 2);
            yield* sql`UPDATE closed_threads SET data = '{' WHERE thread_id = ${BESIDE}`;
          } else yield* sql`UPDATE threads SET thread_json = '{' WHERE id = ${BESIDE}`;
          expect(yield* ask({ machineId: MACHINE })).toEqual(UNTOLD);
        }),
      ),
  );

  it.effect("for an id Gram doesn't know the writer by: another person's", () =>
    asked((ask) =>
      Effect.gen(function* () {
        yield* make(HERE);
        for (const person of ["Ada", "ada ", "org:ada", "slack:U7"])
          expect((yield* ask({ threadId: HERE, person })).body, person).not.toEqual(
            NOBODY_ELSE.body,
          );
      }),
    ),
  );

  it.effect("is refused for a body that isn't one", () =>
    asked((ask) =>
      Effect.gen(function* () {
        for (const body of [
          {},
          { threadId: HERE, machineId: MACHINE },
          { threadId: "a/b" },
          { machineId: 7 },
          { machineId: MACHINE, startedAt: "yesterday" },
          { threadId: HERE, startedAt: 1 },
          { threadId: HERE, person: "" },
          { threadId: HERE, person: undefined },
        ])
          expect((yield* ask(body)).status, JSON.stringify(body)).toBe(400);
      }),
    ),
  );
});
