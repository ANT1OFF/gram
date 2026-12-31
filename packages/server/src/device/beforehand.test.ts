// What a thread may ask of a computer whose person isn't there: only one no other person wrote in, as
// far as can be told, and only as a request the device decides about by its own record.
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { SqlClient } from "../platform/unstable.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "../runtime/test-harness.ts";
import { DEVICE_APP } from "./app-tool.ts";
import { DEVICE_LIST_FILES, DEVICE_READ_FILE, DEVICE_RUN } from "./tools.ts";
import {
  ADA,
  BO,
  deviceKey,
  fakeDevice,
  FOLDER,
  grantFor,
  idle,
  sentCount,
  setup,
  NUMBERS,
} from "./device-tools.testing.ts";

const RUN = { folder: "site", command: "npm test", reason: "check" };
type Answers = Parameters<typeof fakeDevice>[2];

const knows = (answers: Answers = {}, owner = ADA) => {
  const key = deviceKey();
  return {
    key,
    ...fakeDevice(key, owner, answers, ["read", "exec"], { apps: [NUMBERS], standing: true }),
  };
};

const plain = () => {
  const key = deviceKey();
  return { key, ...fakeDevice(key, ADA) };
};

type World = Effect.Success<ReturnType<typeof woken>>;
const outside: ReadonlyArray<
  readonly [string, (w: World) => Effect.Effect<unknown, unknown, never>]
> = [
  [
    "a comment on GitHub",
    (w) =>
      w.runtimes.sendNotice(w.thread.id, "review", {
        text: "A comment on GitHub.",
        fromOutside: true,
      }),
  ],
  [
    "somebody in a chat, whom the chat names",
    (w) => w.store.addThreadWords(w.thread.id, { outside: ["slack:U7"] }),
  ],
  [
    "a worker's report on such a comment",
    (w) =>
      Effect.gen(function* () {
        const { id } = yield* w.runtimes.create({
          projectRoot: "/work/repo",
          checkout: { kind: "main", path: "/work/repo" },
        });
        yield* w.store.addThreadWords(id, { people: [ADA.id], outside: [undefined] });
        yield* w.runtimes.sendNotice(w.thread.id, "report", { text: "A report.", wordsFrom: [id] });
      }),
  ],
];

/** A thread of Ada's that only she and Gram wrote in, in a turn that a wake began. */
const woken = (devices: ReadonlyArray<ReturnType<typeof knows>>) =>
  Effect.gen(function* () {
    const w = yield* setup(devices.map(({ device }) => device));
    yield* w.runtimes.sendNotice(w.thread.id, "wake:1", { text: "It is time.", wordsFrom: [] });
    yield* sentCount(w.session, 2);
    return { ...w, run: () => w.session.callTool(DEVICE_RUN, RUN) };
  });

describe("a thread whose person is away", () => {
  it.effect(
    "asks the computer without a grant, and says that a permission from beforehand is meant",
    () =>
      Effect.gen(function* () {
        const mac = knows({
          exec: Stream.fromIterable([
            { kind: "started", standing: true },
            { kind: "exit", code: 0, truncated: false, timedOut: false },
          ]),
        });
        const w = yield* woken([mac]);
        expect(yield* w.run()).toMatchObject({ exitCode: 0 });
        const { payload } = mac.asked[0]!;
        expect(payload).toMatchObject({
          standing: true,
          actor: { id: ADA.id },
          thread: { id: w.thread.id },
          folderId: FOLDER.id,
          timeoutMs: 120_000,
        });
        expect(payload).not.toHaveProperty("grant");
        expect(payload).not.toHaveProperty("othersWrote");
        expect(w.sunk.find((event) => event.type === "device.answered")?.data).toMatchObject({
          allowed: true,
          standing: true,
        });
        yield* w.session.callTool(DEVICE_READ_FILE, { folder: "site", path: "README.md" });
        yield* w.session.callTool(DEVICE_LIST_FILES, { folder: "site" });
        expect(mac.asked.map((each) => [each.call, each.payload.standing])).toEqual([
          ["exec", true],
          ["read", true],
          ["list", true],
        ]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("never asks for an app", () =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* woken([mac]);
      expect(yield* w.session.callTool(DEVICE_APP, { step: "open", app: "Numbers" })).toMatchObject(
        { refused: "no-device-turn" },
      );
      expect(mac.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says how to be asked when the person didn't allow the folder for that", () =>
    Effect.gen(function* () {
      const mac = knows({ exec: Stream.fromIterable([{ kind: "refused", why: "nobody-there" }]) });
      const w = yield* woken([mac]);
      expect(yield* w.run()).toMatchObject({
        refused: "nobody-there",
        message: expect.stringContaining("Ask them to write from their desktop app"),
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each(outside)("goes on asking after %s came in", ([, comes]) =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* woken([mac]);
      yield* comes(w);
      yield* w.run();
      expect(mac.asked).toHaveLength(1);
      expect(mac.asked[0]!.payload).toMatchObject({ standing: true });
      expect(mac.asked[0]!.payload).not.toHaveProperty("othersWrote");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("goes on asking in an orchestrator nobody started, by who wrote there", () =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* woken([mac]);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE threads SET thread_json =
        json_set(json_remove(thread_json, '$.startedBy'), '$.role', 'orchestrator')`;
      expect(yield* w.store.getThread(w.thread.id)).not.toHaveProperty("startedBy");
      yield* w.store.addThreadWords(w.thread.id, { outside: ["slack:U7"] });
      yield* w.run();
      expect(mac.asked).toHaveLength(1);
      yield* w.store.addThreadWords(w.thread.id, { people: [BO.id] });
      expect(yield* w.run()).toMatchObject({ refused: "no-device-turn" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  const REFUSED = { refused: "no-device-turn" };
  it.effect.each([
    [
      "a notice carries words nobody vouches for",
      (w) => w.runtimes.sendNotice(w.thread.id, "review", { text: "A comment on GitHub." }),
    ],
    ["someone else acted in it", (w) => w.store.addThreadWords(w.thread.id, { people: [BO.id] })],
    [
      "another thread's words reached it, which hold somebody else's",
      (w) =>
        w.runtimes.sendNotice(w.thread.id, "report", {
          text: "A report.",
          wordsFrom: ["t-elsewhere" as ThreadId],
        }),
    ],
  ] satisfies ReadonlyArray<
    readonly [
      string,
      (w: Effect.Success<ReturnType<typeof woken>>) => Effect.Effect<unknown, unknown>,
    ]
  >)("asks nothing once %s", ([, happens]) =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* woken([mac]);
      yield* w.run();
      expect(mac.asked).toHaveLength(1);
      yield* happens(w);
      expect(yield* w.run()).toMatchObject(REFUSED);
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      yield* w.runtimes.sendNotice(w.thread.id, "wake:2", { text: "Again.", wordsFrom: [] });
      expect(yield* w.run()).toMatchObject(REFUSED);
      expect(mac.asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live(
    "asks nothing from the moment a notice goes to its agent, before the agent takes it",
    () =>
      Effect.gen(function* () {
        const mac = knows();
        const w = yield* woken([mac]);
        const reached = Deferred.makeUnsafe<void>();
        const taken = Deferred.makeUnsafe<void>();
        yield* (yield* FakeAgentControl).setSteerHold(
          Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(taken)),
        );
        const notice = yield* w.runtimes
          .sendNotice(w.thread.id, "review", { text: "A comment on GitHub." })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(reached);
        expect(yield* w.run()).toMatchObject(REFUSED);
        expect(mac.asked).toEqual([]);
        yield* Deferred.succeed(taken, undefined);
        yield* Fiber.join(notice);
      }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.effect("asks nothing where whose words it holds isn't known", () =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* woken([mac]);
      yield* (yield* SqlClient.SqlClient)`DELETE FROM thread_words`;
      expect(yield* w.run()).toMatchObject(REFUSED);
      expect(mac.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each([
    ["doesn't know such requests", () => [plain()]],
    ["is one of two", () => [knows(), knows()]],
    ["is another's", () => [knows({}, BO)]],
    ["isn't there", () => []],
  ] as const)("asks nothing of a computer that %s", ([, devices]) =>
    Effect.gen(function* () {
      const macs = devices();
      const w = yield* woken(macs);
      expect(yield* w.run()).toMatchObject(REFUSED);
      for (const { asked } of macs) expect(asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("asks nothing for a worker", () =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* setup([mac.device], {
        spawnedBy: { threadId: "t-orchestrator" as ThreadId, feature: "site" },
      });
      yield* w.runtimes.sendNotice(w.thread.id, "wake:1", { text: "Go on.", wordsFrom: [] });
      yield* sentCount(w.session, 2);
      expect(yield* w.session.callTool(DEVICE_RUN, RUN)).toMatchObject({ why: "worker" });
      expect(mac.asked).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("has a command stopped when someone else's words come in", () =>
    Effect.gen(function* () {
      const mac = knows({
        exec: Stream.concat(Stream.fromIterable([{ kind: "started" as const }]), Stream.never),
      });
      const w = yield* woken([mac]);
      const running = yield* w.run().pipe(Effect.forkScoped);
      while (mac.asked.length === 0) yield* Effect.sleep("5 millis");
      yield* w.store.addThreadWords(w.thread.id, { people: [BO.id] });
      expect(yield* Fiber.join(running)).toMatchObject({ refused: "turn-changed" });
      expect(mac.asked.map(({ call }) => call)).toEqual(["exec", "cancel"]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});

describe("a turn of the person's own messages", () => {
  it.effect("asks about an app as ever, with no word of a permission from beforehand", () =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* setup([mac.device]);
      const grant = grantFor(mac.key, w.thread.id);
      yield* w.as(ADA.id).send(grant);
      yield* sentCount(w.session, 2);
      yield* w.session.callTool(DEVICE_APP, { step: "open", app: "Numbers" });
      expect(mac.asked[0]).toMatchObject({ call: "app", payload: { grant } });
      expect(mac.asked[0]!.payload).not.toHaveProperty("standing");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect.each([
    ["another person wrote", BO.id, true],
    ["it can't be told who wrote part", undefined, false],
  ] as const)("says that %s in the thread before", ([, writer, known]) =>
    Effect.gen(function* () {
      const mac = knows();
      const w = yield* setup([mac.device]);
      const grant = grantFor(mac.key, w.thread.id);
      yield* w.as(ADA.id).send(grant);
      yield* sentCount(w.session, 2);
      yield* w.session.callTool(DEVICE_RUN, RUN);
      yield* w.store.addThreadWords(w.thread.id, { outside: [undefined] });
      yield* w.session.callTool(DEVICE_RUN, RUN);
      yield* w.store.addThreadWords(w.thread.id, { people: [writer] });
      yield* w.session.callTool(DEVICE_RUN, RUN);
      const [first, outsideText, second] = mac.asked.map(({ payload }) => payload);
      expect(first).toMatchObject({ grant, standing: true });
      expect(first).not.toHaveProperty("othersWrote");
      expect(outsideText).toMatchObject({ grant, standing: true });
      expect(outsideText).not.toHaveProperty("othersWrote");
      expect(second?.["anotherPerson"]).toBe(known ? true : undefined);
      expect(second).toMatchObject({ grant, othersWrote: true });
      expect(second).not.toHaveProperty("standing");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
