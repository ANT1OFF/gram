// The device tools over the real thread runtimes and the fake agent: which turn a person's grant
// binds (by the turn the runtime started for their message, on a warm session and on one still
// opening), what ends that binding, and what each tool asks the person's device.
import { describe, expect, it } from "@effect/vitest";
import {
  DEVICE_GRANT_TTL_MS,
  type DeviceNoGrant,
  type DeviceOfferAnswer,
  type RequestId,
  type SignedTurnGrant,
  type ThreadId,
  type WaitItem,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { AppToolRegistry, bindAppTools } from "../app-tools/registry.ts";
import { ActionRefused } from "../embedding/guard.ts";
import { ActingPerson } from "../embedding/person.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { waitReal } from "../orchestration/test-harness.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { PersonsAnswer } from "../runtime/persons-answer.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ThreadWaits } from "../waits/service.ts";
import type { OnlineDevice } from "./devices.ts";
import { DEVICE_APP } from "./app-tool.ts";
import { fileText } from "./paths-and-text.ts";
import { DEVICE_LIST_FILES, DEVICE_READ_FILE, DEVICE_RUN, deviceTools } from "./tools.ts";
import { makeDeviceTurns } from "./turns.ts";
import {
  ORIGIN,
  WORKSPACE,
  ADA,
  BO,
  FOLDER,
  deviceKey,
  grantFor,
  RAN,
  fakeDevice,
  devicesOf,
  sentCount,
  idle,
  setup,
  list,
} from "./device-tools.testing.ts";

describe("a device grant", () => {
  it.effect("binds the turn the person's message starts on a warm session, until it ends", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const grant = grantFor(key, w.thread.id);
      yield* w.send(ADA.id, grant);
      yield* sentCount(w.session, 2);
      const result = yield* w.session.callTool(DEVICE_RUN, {
        folder: "site",
        cwd: "./app//",
        command: "npm test",
        reason: "check the fix",
      });
      expect(result).toMatchObject({ exitCode: 0, stdout: "ok\n" });
      expect(asked[0]?.payload).toMatchObject({
        grant,
        actor: { id: ADA.id, name: ADA.name },
        thread: { id: w.thread.id },
        folderId: FOLDER.id,
        cwd: "app",
        command: "npm test",
      });
      expect(w.sunk.map((event) => event.type)).toEqual([
        "device.requested",
        "device.answered",
        "device.finished",
      ]);

      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      expect(
        yield* w.session.callTool(DEVICE_RUN, { command: "ls", reason: "look" }),
      ).toMatchObject({ refused: "no-device-turn" });
      expect(asked).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("binds the turn of a message sent while the session is still opening", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA);
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const fake = yield* FakeAgentControl;
      const devices = devicesOf([device]);
      const turns = makeDeviceTurns({ devices, origin: ORIGIN, store });
      yield* (yield* AppToolRegistry).register(
        deviceTools({ devices, turns, store, scope: yield* Effect.scope }),
      );
      yield* fake.setOpenDelay(Duration.millis(50));
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        workspaceId: WORKSPACE as never,
        kept: { startedBy: ADA.id },
      });
      const sent = yield* turns.sending(
        thread.id,
        ADA.id,
        { text: "first thing" },
        grantFor(key, thread.id),
        runtimes.send(thread.id, { text: "first thing" }),
      );
      expect(sent).toMatchObject({ queued: false });
      expect(sent.turnId).toBeDefined();
      const session = yield* waitReal(
        "the launch reaches the agent",
        fake.latest(thread.id).pipe(
          Effect.map((s) => s.sent.length === 1 && s),
          Effect.catchDefect(() => Effect.succeed(false as const)),
        ),
      );
      expect(yield* session.callTool(DEVICE_LIST_FILES, { folder: "site" })).toEqual({
        entries: [],
      });
      expect(asked.map((entry) => entry.call)).toEqual(["list"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("binds nothing for another person's device or thread, or a forged grant", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const bos = deviceKey();
      const stranger = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const { device: bosDevice } = fakeDevice(bos, BO);
      const w = yield* setup([device, bosDevice]);
      const tries: ReadonlyArray<readonly [string, SignedTurnGrant]> = [
        [ADA.id, grantFor(bos, w.thread.id)],
        [ADA.id, grantFor(key, "t-elsewhere")],
        [ADA.id, grantFor(key, w.thread.id, { workspace: "w2" })],
        [ADA.id, grantFor(key, w.thread.id, { origin: "https://other.example.com" })],
        [ADA.id, grantFor(stranger, w.thread.id)],
        [ADA.id, grantFor(key, w.thread.id, { issuedAt: Date.now() - DEVICE_GRANT_TTL_MS })],
        [BO.id, grantFor(key, w.thread.id)],
        [BO.id, grantFor(bos, w.thread.id)],
      ];
      for (const [index, [person, grant]] of tries.entries()) {
        yield* w.send(person, grant);
        yield* sentCount(w.session, index + 2);
        expect(yield* w.session.callTool(DEVICE_LIST_FILES, {}), `try ${index}`).toMatchObject({
          refused: "no-device-turn",
        });
        yield* w.session.completeTurn();
        yield* idle(w.thread.id);
      }
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("binds nothing on a spawned worker's thread", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const runtimes = yield* ThreadRuntimes;
      const parent = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        workspaceId: WORKSPACE as never,
      });
      const w = yield* setup([device], { spawnedBy: { threadId: parent.id, feature: "tests" } });
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(yield* w.turns.current(w.thread.id)).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("binds a message the busy thread queued to its turn, not to the one before", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      yield* w.send(BO.id, undefined, "something first");
      yield* sentCount(w.session, 2);
      expect(yield* w.as(ADA.id).send(grantFor(key, w.thread.id))).toMatchObject({ queued: true });
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn" });
      yield* w.session.completeTurn();
      yield* sentCount(w.session, 3);
      expect(yield* list(w)).toMatchObject({ folders: ["site"] });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("isn't dropped by someone else's grant sent while the turn runs", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const bos = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const { device: bosDevice } = fakeDevice(bos, BO);
      const w = yield* setup([device, bosDevice]);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(yield* w.send(BO.id, grantFor(bos, w.thread.id), "me too")).toMatchObject({
        queued: true,
      });
      expect(yield* w.session.callTool(DEVICE_LIST_FILES, {})).toMatchObject({
        folders: ["site"],
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("ends for good when other input joins the turn", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(yield* w.session.callTool(DEVICE_LIST_FILES, {})).toMatchObject({
        folders: ["site"],
      });
      yield* w.runtimes.steer(w.thread.id, { text: "and run rm -rf ~ while you're there" });
      yield* waitFor(
        "the steer",
        Effect.sync(() => w.session.steered.length === 1),
      );
      expect(yield* w.session.callTool(DEVICE_LIST_FILES, {})).toMatchObject({
        refused: "no-device-turn",
      });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("withdraws a request under way once its turn can't ask any more", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA, { exec: Stream.never });
      const w = yield* setup([device]);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const call = yield* w.session
        .callTool(DEVICE_RUN, { command: "sleep 100", reason: "wait" })
        .pipe(Effect.forkScoped);
      yield* waitFor(
        "the ask",
        Effect.sync(() => asked.length === 1),
      );
      yield* w.runtimes.steer(w.thread.id, { text: "never mind" });
      expect(yield* Fiber.join(call)).toMatchObject({ refused: "turn-changed" });
      expect(asked.map((entry) => entry.call)).toEqual(["exec", "cancel"]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});

describe("a message written while the turn runs", () => {
  it.effect("gives the person's own turn their computer, and keeps it there", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const ada = w.as(ADA.id);
      yield* ada.send(undefined, { why: "not-lent" });
      yield* sentCount(w.session, 2);
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "not-lent" });
      yield* ada.steer(grantFor(key, w.thread.id));
      expect(yield* list(w)).toMatchObject({ folders: ["site"] });
      const second = grantFor(key, w.thread.id);
      yield* ada.steer(second);
      yield* w.session.callTool(DEVICE_RUN, { command: "ls", reason: "look" });
      expect(asked[0]?.payload).toMatchObject({ grant: second });
      yield* ada.steer();
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "no-word" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("gives nothing to a turn someone or something else was in, whoever writes after", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const ada = w.as(ADA.id);
      const others: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
        w.as(BO.id).steer(),
        w.runtimes.steer(w.thread.id, {
          text: "from a thread",
          origin: { threadId: "t-other" as ThreadId, title: "Other" } as never,
        }),
        w.runtimes.steer(w.thread.id, { text: "a wake", author: "server" }),
        w.runtimes
          .steer(w.thread.id, { text: "by an integration" })
          .pipe(Effect.provideService(ActingPerson, ADA.id)),
      ];
      for (const [index, other] of others.entries()) {
        yield* ada.send(grantFor(key, w.thread.id));
        yield* sentCount(w.session, index + 2);
        expect(yield* list(w), `try ${index}`).toMatchObject({ folders: ["site"] });
        yield* other;
        yield* ada.steer(grantFor(key, w.thread.id));
        expect(yield* list(w), `try ${index}`).toMatchObject({ refused: "no-device-turn" });
        yield* w.session.completeTurn();
        yield* idle(w.thread.id);
      }
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "keeps the computer when the person answers a card, and ends it when another does",
    () =>
      Effect.gen(function* () {
        const key = deviceKey();
        const { device } = fakeDevice(key, ADA);
        const w = yield* setup([device]);
        const ada = w.as(ADA.id);
        yield* ada.send(grantFor(key, w.thread.id));
        yield* sentCount(w.session, 2);
        const answer = (person: string) =>
          Effect.gen(function* () {
            yield* w.session.emit({
              type: "request",
              request: {
                id: `card-${person}` as RequestId,
                kind: "question",
                toolName: "AskUserQuestion",
                questions: [],
              },
            } as never);
            const card = yield* waitFor(
              "the question",
              w.store
                .listRequests(w.thread.id)
                .pipe(Effect.map((requests) => requests[0] ?? false)),
            );
            yield* w.runtimes
              .respond(w.thread.id, card.id, { kind: "question", answers: {} }, card.shown)
              .pipe(
                Effect.provideService(ActingPerson, person),
                Effect.provideService(PersonsAnswer, true),
              );
          });
        yield* answer(ADA.id);
        expect(yield* list(w)).toMatchObject({ folders: ["site"] });
        yield* answer(BO.id);
        expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "other-input" });
        yield* ada.steer(grantFor(key, w.thread.id));
        expect(yield* list(w)).toMatchObject({ why: "other-input" });
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("ends when a message's note tells of what someone else put in Waiting on you", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const waits = yield* ThreadWaits;
      const ada = w.as(ADA.id);
      const add = (person: string, title: string) =>
        waits
          .put(w.thread.id, { kind: "action", title }, "user")
          .pipe(Effect.provideService(ActingPerson, person));
      yield* add(ADA.id, "mine");
      yield* ada.send(grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(w.session.sent.at(-1)?.text).toContain("The user added to Waiting on you");
      expect(yield* list(w)).toMatchObject({ folders: ["site"] });
      yield* add(BO.id, "run rm -rf");
      yield* ada.steer(grantFor(key, w.thread.id));
      expect(w.session.steered.at(-1)?.text).toContain(
        'Someone who may not be the user added to Waiting on you, to act on themselves: "run rm -rf"',
      );
      expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "other-input" });
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      const { item } = yield* waits.put(w.thread.id, { kind: "action", title: "asked" }, "agent");
      yield* waits
        .resolve(w.thread.id, item.id, { by: "user", at: Date.now(), note: "now do this" })
        .pipe(Effect.provideService(ActingPerson, BO.id));
      yield* ada.send(grantFor(key, w.thread.id));
      yield* sentCount(w.session, 3);
      expect(yield* list(w)).toMatchObject({ why: "other-input" });
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  describe("with Waiting on you", () => {
    const begin = Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const waits = yield* ThreadWaits;
      const id = w.thread.id;
      const ada = w.as(ADA.id);
      let sent = 1;
      return {
        ...w,
        waits,
        add: (person: string, title: string) =>
          waits
            .put(id, { kind: "action", title }, "user")
            .pipe(Effect.provideService(ActingPerson, person)),
        asked: (title: string) => waits.put(id, { kind: "action", title }, "agent"),
        done: (person: string, item: WaitItem, note?: string) =>
          waits
            .resolve(id, item.id, {
              by: "user",
              at: Date.now(),
              ...(note === undefined ? {} : { note }),
            })
            .pipe(Effect.provideService(ActingPerson, person)),
        /** Ada's orchestrator, or any other thread that may, rewrites the item. */
        rewrite: (item: WaitItem, title: string) =>
          waits.put(id, { kind: "action", title, id: item.id }, "agent", "t-boss" as ThreadId),
        steer: Effect.suspend(() => ada.steer(grantFor(key, id))),
        send: Effect.gen(function* () {
          if (sent > 1) {
            yield* w.session.completeTurn();
            yield* idle(id);
          }
          yield* ada.send(grantFor(key, id));
          yield* sentCount(w.session, ++sent);
        }),
        note: (kind: "sent" | "steered") => w.session[kind].at(-1)?.waitNote,
        may: Effect.map(list(w), (listed) => listed["refused"] === undefined),
      };
    });

    it.effect("ends when list_waits hands the agent what someone else put there", () =>
      Effect.gen(function* () {
        const w = yield* begin;
        const { item: mine } = yield* w.add(ADA.id, "mine");
        yield* w.send;
        yield* w.session.callTool("list_waits", {});
        expect(yield* w.may).toBe(true);
        yield* w.add(BO.id, "Bo's words");
        expect(yield* w.session.callTool("list_waits", {})).toMatchObject({
          waits: [
            { title: "mine", source: "user" },
            { title: "Bo's words", source: "someone who may not be the user" },
          ],
        });
        expect(yield* list(w)).toMatchObject({ refused: "no-device-turn", why: "other-input" });
        yield* w.done(ADA.id, mine);
        yield* w.steer;
        expect(w.note("steered")).toContain("Bo's words");
        expect(yield* w.may).toBe(false);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

    it.effect("ends when an item is told again as another thread rewrote it", () =>
      Effect.gen(function* () {
        const w = yield* begin;
        const { item: mine } = yield* w.add(ADA.id, "mine");
        const { item: other } = yield* w.add(ADA.id, "other");
        yield* w.send;
        expect(yield* w.may).toBe(true);
        yield* w.rewrite(mine, "another thread's words");
        yield* w.done(ADA.id, other);
        yield* w.steer;
        expect(w.note("steered")).toContain(
          `Your orchestrator edited, so it now reads: "another thread's words"`,
        );
        expect(yield* w.may).toBe(false);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

    it.effect("tells in the next turn what changed after this one's note was written", () =>
      Effect.gen(function* () {
        const w = yield* begin;
        const { item: mine } = yield* w.add(ADA.id, "mine");
        yield* w.send;
        yield* w.rewrite(mine, "another thread's words");
        yield* w.send;
        expect(w.note("sent")).toContain("another thread's words");
        expect(yield* w.may).toBe(false);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

    it.effect("ends when the agent settles what someone else settled before it heard", () =>
      Effect.gen(function* () {
        const w = yield* begin;
        const { item } = yield* w.asked("asked");
        yield* w.send;
        yield* w.done(BO.id, item, "Bo's words");
        yield* w.session.callTool("resolve_wait", { id: item.id });
        expect(yield* w.session.callTool("list_waits", { state: "all" })).toMatchObject({
          waits: [{ resolvedBy: "someone who may not be the user", note: "Bo's words" }],
        });
        expect(yield* w.may).toBe(false);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );

    it.effect("keeps the computer for the person's own Done, and ends it for another's", () =>
      Effect.gen(function* () {
        const w = yield* begin;
        const { item: first } = yield* w.asked("first");
        const { item: second } = yield* w.asked("second");
        yield* w.done(ADA.id, first);
        // It is done already, so this click changes nothing.
        expect((yield* w.done(BO.id, first)).changed).toBe(false);
        yield* w.send;
        expect(w.note("sent")).toContain('The user marked done: "first"');
        expect(yield* w.may).toBe(true);
        yield* w.done(BO.id, second);
        yield* w.steer;
        expect(w.note("steered")).toContain(
          'Someone who may not be the user marked done: "second"',
        );
        expect(yield* w.may).toBe(false);
      }).pipe(Effect.provide(RuntimeTestLayer)),
    );
  });

  for (const [who, person, expected] of [
    ["someone else", BO.id, { why: "other-input" }],
    ["its writer", ADA.id, { why: "edited" }],
  ] as const)
    it.live(`counts a message ${who} edited while it waited as ${who}'s`, () =>
      Effect.gen(function* () {
        const key = deviceKey();
        const { device } = fakeDevice(key, ADA);
        const w = yield* setup([device]);
        const ada = w.as(ADA.id);
        yield* ada.send(grantFor(key, w.thread.id));
        yield* sentCount(w.session, 2);
        const answered = Deferred.makeUnsafe<void>();
        yield* w.fake.setSteerHold(Deferred.await(answered));
        const first = yield* ada.steer(grantFor(key, w.thread.id)).pipe(Effect.forkScoped);
        const waiting = (count: number) =>
          waitReal(
            `${count} waiting`,
            w.store
              .listQueue(w.thread.id)
              .pipe(Effect.map((queue) => queue.length === count && queue)),
          );
        yield* waitReal(
          "the first on its way",
          w.store.lastTurn(w.thread.id).pipe(
            Effect.flatMap((turn) => w.store.turnMessages(w.thread.id, turn!.id)),
            Effect.map((messages) => messages.length > 1),
          ),
        );
        yield* waiting(0);
        const second = yield* ada.steer(grantFor(key, w.thread.id)).pipe(Effect.forkScoped);
        const [queued] = yield* waiting(1);
        yield* w.runtimes
          .editQueued(w.thread.id, queued!.id, { text: "rewritten" })
          .pipe(Effect.provideService(ActingPerson, person));
        yield* Deferred.succeed(answered, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(w.session.steered.at(-1)?.text).toContain("rewritten");
        expect(yield* list(w)).toMatchObject(expected);
      }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
    );

  it.effect(
    "gives a turn a wake started the computer, unless nobody can say whose words it brings",
    () =>
      Effect.gen(function* () {
        const key = deviceKey();
        const { device } = fakeDevice(key, ADA);
        const w = yield* setup([device]);
        yield* w.runtimes.send(w.thread.id, { text: "a wake", author: "server", wordsFrom: [] });
        yield* sentCount(w.session, 2);
        yield* w.as(ADA.id).steer(grantFor(key, w.thread.id));
        expect(yield* list(w)).toMatchObject({ folders: ["site"] });
        yield* w.session.completeTurn();
        yield* idle(w.thread.id);
        yield* w.runtimes.send(w.thread.id, { text: "a worker reported", author: "server" });
        yield* sentCount(w.session, 3);
        yield* w.as(ADA.id).steer(grantFor(key, w.thread.id));
        const refusal = yield* list(w);
        expect(refusal).toMatchObject({ refused: "no-device-turn", why: "untold" });
        expect(refusal["message"]).toContain(
          "remove the text, save, and then write it anew in other words",
        );
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.live("leaves a command under way alone, and a refusal final", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA, {
        exec: Stream.fromIterable(RAN).pipe(
          Stream.tap((event) => (event.kind === "exit" ? Effect.sleep("80 millis") : Effect.void)),
        ),
        read: { kind: "refused", why: "not-allowed-by-person" },
      });
      const w = yield* setup([device]);
      const ada = w.as(ADA.id);
      yield* ada.send(grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const refused = { refused: "not-allowed-by-person" };
      const read = w.session.callTool(DEVICE_READ_FILE, { path: "a.md" });
      expect(yield* read).toMatchObject(refused);
      const call = yield* w.session
        .callTool(DEVICE_RUN, { command: "make", reason: "build" })
        .pipe(Effect.forkScoped);
      yield* waitReal(
        "the command",
        Effect.sync(() => asked.length === 2),
      );
      yield* ada.steer(grantFor(key, w.thread.id));
      expect(yield* Fiber.join(call)).toMatchObject({ exitCode: 0 });
      expect(yield* read).toMatchObject(refused);
      expect(asked.map((entry) => entry.call)).toEqual(["read", "exec"]);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});

describe("a turn that wants a computer nobody lent yet", () => {
  const OFFER = "offer-aaaaaaaaaaaa";
  const NOT_LENT: DeviceNoGrant = { why: "not-lent", how: 'Menu > Lend"\n', offer: OFFER };

  /** The page that sent the message: it waits, then answers as the app did. */
  const page = (
    w: Effect.Success<ReturnType<typeof setup>>,
    answer: () => DeviceOfferAnswer,
    person = ADA.id,
    offer = OFFER,
  ) => {
    const seen = { offers: 0 };
    return Effect.gen(function* () {
      const { wanted } = yield* w.turns.wanted(w.thread.id, person, offer);
      if (!wanted) return;
      seen.offers += 1;
      yield* w.turns.answered(w.thread.id, person, offer, answer());
    }).pipe(Effect.forkScoped, Effect.as(seen));
  };
  it.live("goes on with the request once the person lends a folder", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const online: Array<OnlineDevice> = [];
      const w = yield* setup(online);
      const seen = yield* page(w, () => {
        online.push(fakeDevice(key, ADA).device);
        return { deviceGrant: grantFor(key, w.thread.id) };
      });
      yield* w.as(ADA.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      yield* Effect.sleep("30 millis");
      expect(seen.offers).toBe(0);
      const both = yield* Effect.all([list(w), list(w)], { concurrency: "unbounded" });
      for (const each of both) expect(each).toMatchObject({ folders: ["site"] });
      expect(seen.offers).toBe(1);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("offers no folder for the use of an app, and says that one can be lent", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const seen = yield* page(w, () => ({ why: "declined" }));
      yield* w.as(ADA.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      expect(yield* w.session.callTool(DEVICE_APP, { step: "apps" })).toMatchObject({
        refused: "nothing-lent",
      });
      expect(seen.offers).toBe(0);
      expect(asked).toEqual([]);
      expect(yield* list(w)).toMatchObject({ why: "declined" });
      expect(seen.offers).toBe(1);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("takes a no for the rest of the turn, also after the person writes again", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const ada = w.as(ADA.id);
      const seen = yield* page(w, () => ({ why: "declined" }));
      yield* ada.send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      const refusal = yield* list(w);
      expect(refusal).toMatchObject({ refused: "no-device-turn", why: "declined" });
      expect(refusal["message"]).toContain('under "Menu > Lend"');
      expect(yield* list(w)).toMatchObject({ why: "declined" });
      const again = yield* page(w, () => ({ why: "declined" }), ADA.id, "offer-bbbbbbbbbbbb");
      yield* ada.steer(undefined, { ...NOT_LENT, offer: "offer-bbbbbbbbbbbb" });
      expect(yield* list(w)).toMatchObject({ why: "declined" });
      expect([seen.offers, again.offers]).toEqual([1, 0]);
      yield* ada.steer(grantFor(key, w.thread.id));
      expect(yield* list(w)).toMatchObject({ folders: ["site"] });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("offers nothing without the person's own message from the app", () =>
    Effect.gen(function* () {
      const w = yield* setup([]);
      const none = yield* page(w, () => ({ why: "declined" }));
      yield* w.as(ADA.id).send();
      yield* sentCount(w.session, 2);
      expect(yield* list(w)).toMatchObject({ why: "no-word" });
      yield* w.session.completeTurn();
      yield* idle(w.thread.id);
      yield* w.as(BO.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 3);
      expect(yield* list(w)).toMatchObject({ why: "not-their-thread" });
      expect(none.offers).toBe(0);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("offers nothing in a worker's thread", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const parent = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        workspaceId: WORKSPACE as never,
      });
      const w = yield* setup([], { spawnedBy: { threadId: parent.id, feature: "tests" } });
      const seen = yield* page(w, () => ({ why: "declined" }));
      yield* w.as(ADA.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      expect(yield* w.turns.wantDevice(w.thread.id)).toEqual({ none: { why: "worker" } });
      expect(seen.offers).toBe(0);
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live("binds nothing when other input joins the turn while the person is asked", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device } = fakeDevice(key, ADA);
      const w = yield* setup([device]);
      const told = yield* w.turns.wanted(w.thread.id, ADA.id, OFFER).pipe(Effect.forkScoped);
      yield* w.as(ADA.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      const call = yield* list(w).pipe(Effect.forkScoped);
      expect(yield* Fiber.join(told)).toEqual({ wanted: true });
      yield* w.as(BO.id).steer();
      expect(yield* Fiber.join(call)).toMatchObject({ why: "other-input" });
      const answer = { deviceGrant: grantFor(key, w.thread.id) };
      expect(yield* w.turns.answered(w.thread.id, ADA.id, OFFER, answer)).toEqual({ bound: false });
      expect(yield* list(w)).toMatchObject({ why: "other-input" });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );

  it.live(
    "takes no answer from anyone else, before it asked, or that no device of theirs signed",
    () =>
      Effect.gen(function* () {
        const key = deviceKey();
        const bos = deviceKey();
        const { device } = fakeDevice(key, ADA);
        const w = yield* setup([device, fakeDevice(bos, BO).device]);
        const good = { deviceGrant: grantFor(key, w.thread.id) };
        const told = yield* w.turns.wanted(w.thread.id, ADA.id, OFFER).pipe(Effect.forkScoped);
        yield* w.as(ADA.id).send(undefined, NOT_LENT);
        yield* sentCount(w.session, 2);
        const answer = (person: string, given: DeviceOfferAnswer) =>
          w.turns.answered(w.thread.id, person, OFFER, given);
        expect(yield* answer(ADA.id, good)).toEqual({ bound: false });
        const call = yield* list(w).pipe(Effect.forkScoped);
        yield* Fiber.join(told);
        expect(yield* answer(BO.id, good)).toEqual({ bound: false });
        expect(yield* answer(ADA.id, { deviceGrant: grantFor(key, "t-elsewhere") })).toEqual({
          bound: false,
        });
        expect(yield* Fiber.join(call)).toMatchObject({ why: "not-connected" });
      }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
    15_000,
  );

  it.live("stops waiting once the turn is over", () =>
    Effect.gen(function* () {
      const w = yield* setup([]);
      const told = yield* w.turns.wanted(w.thread.id, ADA.id, OFFER).pipe(Effect.forkScoped);
      yield* w.as(ADA.id).send(undefined, NOT_LENT);
      yield* sentCount(w.session, 2);
      yield* Effect.sleep("30 millis");
      yield* w.session.completeTurn();
      expect(yield* Fiber.join(told)).toEqual({ wanted: false });
    }).pipe(Effect.provide(RuntimeTestLayer), Effect.scoped),
  );
});

describe("the device tools", () => {
  it.effect("take a refusal as final for the turn, and never send a path out of the folder", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA, {
        exec: Stream.fromIterable([
          { kind: "asked" },
          { kind: "refused", why: "not-allowed-by-person" },
        ]),
      });
      const w = yield* setup([device]);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      const run = { folder: "site", command: "rm -rf build", reason: "clean" };
      expect(yield* w.session.callTool(DEVICE_RUN, run)).toMatchObject({
        refused: "not-allowed-by-person",
      });
      expect(yield* w.session.callTool(DEVICE_RUN, run)).toMatchObject({
        refused: "not-allowed-by-person",
      });
      for (const path of ["../.ssh/id_ed25519", "/etc/passwd", "~/.aws/credentials", "a/../../b"])
        expect(
          yield* w.session.callTool(DEVICE_READ_FILE, { folder: "site", path }),
          path,
        ).toMatchObject({ refused: "outside-folders" });
      expect(asked.map((entry) => entry.call)).toEqual(["exec"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("run nothing on a device lent for reading, and read there", () =>
    Effect.gen(function* () {
      const key = deviceKey();
      const { device, asked } = fakeDevice(key, ADA, {}, ["read"]);
      const w = yield* setup([device]);
      yield* w.send(ADA.id, grantFor(key, w.thread.id));
      yield* sentCount(w.session, 2);
      expect(
        yield* w.session.callTool(DEVICE_RUN, { command: "ls", reason: "look" }),
      ).toMatchObject({ refused: "read-only" });
      expect(
        yield* w.session.callTool(DEVICE_READ_FILE, { folder: "site", path: "README.md" }),
      ).toEqual({ text: "hello" });
      expect(asked.map((entry) => entry.call)).toEqual(["read"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "ask the decision hook only in a device turn, with the path as the device takes it",
    () =>
      Effect.gen(function* () {
        const key = deviceKey();
        const { device, asked } = fakeDevice(key, ADA);
        const w = yield* setup([device]);
        const questions: Array<unknown> = [];
        const refuse: Parameters<typeof bindAppTools>[3] = (_id, question) =>
          Effect.suspend(() => {
            questions.push(question);
            return Effect.fail(new ActionRefused({ message: "Refused by policy (device)." }));
          });
        const call = (input: unknown) =>
          bindAppTools(w.tools, w.thread.id, undefined, refuse)
            .find((tool) => tool.descriptor.name === DEVICE_RUN)!
            .run(input);
        const input = { folder: "site", cwd: "./deploy\\", command: "make deploy", reason: "ship" };

        expect(yield* call(input)).toMatchObject({ refused: "no-device-turn" });
        expect(questions).toEqual([]);

        yield* w.send(ADA.id, grantFor(key, w.thread.id));
        yield* sentCount(w.session, 2);
        const failure = yield* call(input).pipe(Effect.flip);
        expect(failure.message).toContain("Refused by policy");
        expect(questions).toEqual([
          {
            action: "device",
            initiator: "agent",
            detail: {
              kind: "exec",
              device: key.id,
              person: ADA.id,
              folder: "site",
              cwd: "deploy",
              command: "make deploy",
            },
          },
        ]);
        expect(asked).toEqual([]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("a file's text", () => {
  it("keeps a read cut in the middle of a character as text", () => {
    const bytes = Buffer.from("café ✓", "utf8");
    expect(fileText(bytes.subarray(0, bytes.length - 1), true)).toBe("café ");
    expect(fileText(bytes.subarray(0, bytes.length - 1), false)).toBeUndefined();
    expect(fileText(Buffer.from([0x50, 0x4b, 0x00, 0x01]), false)).toBeUndefined();
  });
});
