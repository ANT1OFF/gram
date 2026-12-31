// An embedding host's conversations: which thread owns each, a reply going out through the event
// sink to a real receiver on loopback, a hand-over, and the return when a worker closes.
import { describe, expect, it } from "@effect/vitest";
import { CONVERSATIONS_PER_THREAD_MAX, applySettingsPatch, type ThreadId } from "@gram/contracts";
import type { SinkBatch, SinkEvent } from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationAppToolsLive } from "../app-tools/conversation-tools.ts";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, makeFakeAgentAdapter } from "../runtime/fake-agent.ts";
import { CheckoutService, TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { DAY_MS } from "../zone-time.ts";
import { Conversations } from "./conversations.ts";
import { EventSink } from "./event-sink.ts";

/** A sink receiver on loopback that keeps what it is sent, in order. */
const receiver = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ close: () => void; url: string; held: Array<SinkEvent> }>((resolve) => {
        const held: Array<SinkEvent> = [];
        const server = createServer((request, response) => {
          const chunks: Array<Buffer> = [];
          request.on("data", (chunk: Buffer) => chunks.push(chunk));
          request.on("end", () => {
            const batch = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SinkBatch;
            for (const event of batch.events) if (event.seq === held.length + 1) held.push(event);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ack: held.length }));
          });
        });
        server.listen(0, "127.0.0.1", () =>
          resolve({
            held,
            url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
            close: () => {
              server.closeAllConnections();
              server.close();
            },
          }),
        );
      }),
  ),
  ({ close }) => Effect.sync(close),
);

const serverLayer = (sinkUrl: string) =>
  ConversationAppToolsLive.pipe(
    Layer.provideMerge(Conversations.layer),
    Layer.provideMerge(AppToolRegistry.layer),
    Layer.provideMerge(ThreadRuntimes.layerOnLocalHost),
    Layer.provideMerge(UsageLimitReadings.layer),
    Layer.provideMerge(EventSink.layer),
    Layer.provideMerge(EventHub.layer),
    Layer.provideMerge(clonedTestStore),
    Layer.provideMerge(makeFakeAgentAdapter({ reply: "echo" })),
    Layer.provideMerge(TurnHooks.layerNoop),
    Layer.provideMerge(CheckoutService.layerNoGit),
    Layer.provideMerge(
      ServerConfig.layer({
        ...TEST_CONFIG,
        dataDir: mkdtempSync(join(tmpdir(), "gram-conversations-")),
        eventSink: { url: sinkUrl, token: "sink-token" },
      }),
    ),
    Layer.orDie,
  );

const eventually = <A, E, R>(label: string, check: Effect.Effect<A | undefined | false, E, R>) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      const value = yield* check;
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const ofType = (held: ReadonlyArray<SinkEvent>, type: string) =>
  held.filter((event) => event.type === type);

const C = { id: "slack:T1/C2/1700000000.000100", label: "Slack · #runbooks" };

describe("conversations", () => {
  it.live("are owned by the thread a host first sends one to, which alone replies there", () =>
    Effect.gen(function* () {
      const sink = yield* receiver;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.updateSettings(
          (settings) => applySettingsPatch(settings, { hosting: { enabled: true } }),
          [["hosting", "enabled"]],
        );
        const runtimes = yield* ThreadRuntimes;
        const conversations = yield* Conversations;
        const fake = yield* FakeAgentControl;
        const make = (spawnedBy?: ThreadId) =>
          runtimes.create({
            projectRoot: "/work/home",
            checkout: { kind: "main", path: "/work/home" },
            ...(spawnedBy === undefined
              ? {}
              : { spawnedBy: { threadId: spawnedBy, feature: "rota" } }),
          });
        const desk = yield* make();
        const other = yield* make();

        // The first thread a message from it is sent to owns it, and the agent is told so.
        expect(yield* conversations.arrive(desk.id, C)).toBe(desk.id);
        yield* runtimes.send(desk.id, { text: "Who is on call?", conversation: C });
        const session = yield* fake.latest(desk.id);
        yield* eventually(
          "the message",
          Effect.sync(() => session.sent.length === 1),
        );
        expect(session.sent[0]!.text).toBe(
          `[From Slack · #runbooks (conversation ${C.id}). Answer there with the \`reply\` tool, naming this conversation; what you write in this chat isn't posted there.]\nWho is on call?`,
        );
        const [stored] = yield* store.listMessages(desk.id);
        expect(stored!.parts).toContainEqual(
          expect.objectContaining({ type: "data-conversation", data: C }),
        );

        // Another thread a message from it reaches doesn't take it, and is told not to answer.
        expect(yield* conversations.arrive(other.id, C)).toBe(desk.id);
        yield* runtimes.send(other.id, { text: "Me too", conversation: C });
        const otherSession = yield* fake.latest(other.id);
        yield* eventually(
          "the second",
          Effect.sync(() => otherSession.sent.length === 1),
        );
        expect(otherSession.sent[0]!.text).toContain("which another thread answers");

        // Only its owner's reply goes out, once per key.
        const reply = { conversation: C.id, text: "Ana is, until 18:00.", key: "k1" };
        const sent = (yield* session.callTool("reply", reply)) as { sent: boolean; id: string };
        expect(sent.sent).toBe(true);
        expect(String(yield* otherSession.callTool("reply", reply).pipe(Effect.flip))).toContain(
          "doesn't own the conversation",
        );
        const replies = yield* eventually(
          "the reply at the host",
          Effect.sync(() => {
            const found = ofType(sink.held, "conversation.reply");
            return found.length === 1 && found;
          }),
        );
        expect(replies[0]).toMatchObject({
          threadId: desk.id,
          data: { id: sent.id, conversation: C.id, text: "Ana is, until 18:00." },
        });

        // Handed to a worker, it is the worker's; closed, it comes back.
        const worker = yield* make(desk.id);
        yield* conversations.hand(desk.id, worker.id, [C.id]);
        expect((yield* store.getThread(worker.id)).conversations).toEqual([
          { ...C, lastActiveAt: expect.any(Number) },
        ]);
        expect((yield* store.getThread(desk.id)).conversations).toBeUndefined();
        expect(String(yield* session.callTool("reply", reply).pipe(Effect.flip))).toContain(
          "doesn't own",
        );
        expect(
          yield* conversations.hand(desk.id, worker.id, [C.id]).pipe(Effect.flip),
        ).toMatchObject({ message: expect.stringContaining("don't own") });
        yield* runtimes.close(worker.id);
        yield* eventually(
          "the return",
          store.getThread(desk.id).pipe(Effect.map((t) => t.conversations?.length === 1)),
        );
        const owners = yield* eventually(
          "the owners at the host",
          Effect.sync(() => {
            const found = ofType(sink.held, "conversation.owner");
            return found.length === 3 && found;
          }),
        );
        expect(owners.map((event) => event.data["owner"])).toEqual([desk.id, worker.id, desk.id]);
      }).pipe(Effect.provide(serverLayer(sink.url)));
    }),
  );

  it.live("move to the thread a host claims one for, and the old owner can't reply there", () =>
    Effect.gen(function* () {
      const sink = yield* receiver;
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.updateSettings(
          (settings) => applySettingsPatch(settings, { hosting: { enabled: true } }),
          [["hosting", "enabled"]],
        );
        const runtimes = yield* ThreadRuntimes;
        const conversations = yield* Conversations;
        const fake = yield* FakeAgentControl;
        const make = () =>
          runtimes.create({
            projectRoot: "/work/home",
            checkout: { kind: "main", path: "/work/home" },
          });
        const before = yield* make();
        const after = yield* make();
        expect(yield* conversations.arrive(before.id, C)).toBe(before.id);
        yield* runtimes.send(before.id, { text: "Who is on call?", conversation: C });
        const old = yield* fake.latest(before.id);
        yield* eventually(
          "the first message",
          Effect.sync(() => old.sent.length === 1),
        );

        // The host claims it for the thread that answers now: that thread owns it, and is told to.
        expect(yield* conversations.claim(after.id, C)).toBe(after.id);
        expect((yield* store.getThread(after.id)).conversations).toEqual([
          { ...C, lastActiveAt: expect.any(Number) },
        ]);
        expect((yield* store.getThread(before.id)).conversations).toBeUndefined();
        yield* runtimes.send(after.id, { text: "Still there?", conversation: C });
        const now = yield* fake.latest(after.id);
        yield* eventually(
          "the claimed message",
          Effect.sync(() => now.sent.length === 1),
        );
        expect(now.sent[0]!.text).toContain("Answer there with the `reply` tool");

        // The old owner's reply, even from a turn under way, is refused: one answer goes out.
        const reply = { conversation: C.id, text: "Ana is.", key: "k1" };
        expect(String(yield* old.callTool("reply", reply).pipe(Effect.flip))).toContain(
          "doesn't own the conversation",
        );
        // Refused by the owner check `reply` makes under the lock a claim takes, not only by the
        // tool's own look before it.
        expect(
          String(yield* conversations.reply(before.id, C.id, "Ana is.", "k2").pipe(Effect.flip)),
        ).toContain("doesn't own");
        expect(((yield* now.callTool("reply", reply)) as { sent: boolean }).sent).toBe(true);
        const replies = yield* eventually(
          "the reply at the host",
          Effect.sync(() => {
            const found = ofType(sink.held, "conversation.reply");
            return found.length === 1 && found;
          }),
        );
        expect(replies[0]).toMatchObject({ threadId: after.id });
        const owners = yield* eventually(
          "the owner changes",
          Effect.sync(() => {
            const found = ofType(sink.held, "conversation.owner");
            return found.length === 2 && found;
          }),
        );
        expect(owners.map((event) => event.data["owner"])).toEqual([before.id, after.id]);

        // Claimed again by its owner, it stays; arriving at another thread still moves nothing.
        expect(yield* conversations.claim(after.id, C)).toBe(after.id);
        expect(yield* conversations.arrive(before.id, C)).toBe(after.id);
        expect((yield* store.getThread(before.id)).conversations).toBeUndefined();
      }).pipe(Effect.provide(serverLayer(sink.url)));
    }),
  );

  it.live(
    "makes room for arrivals and claims by releasing only the least recently active idle conversation",
    () =>
      Effect.gen(function* () {
        const sink = yield* receiver;
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          yield* store.updateSettings(
            (settings) => applySettingsPatch(settings, { hosting: { enabled: true } }),
            [["hosting", "enabled"]],
          );
          const runtimes = yield* ThreadRuntimes;
          const conversations = yield* Conversations;
          const make = () =>
            runtimes.create({
              projectRoot: "/work/home",
              checkout: { kind: "main", path: "/work/home" },
            });
          const home = yield* make();
          const other = yield* make();
          const existing = Array.from({ length: CONVERSATIONS_PER_THREAD_MAX }, (_, index) => ({
            id: `topic-${index}`,
          }));
          const arrival = { id: "new-topic" };
          const claimed = { id: "topic-from-other-thread" };
          yield* conversations.arrive(other.id, claimed);
          const now = yield* Clock.currentTimeMillis;
          yield* runtimes.updateThread(home.id, (thread) => ({
            ...thread,
            conversations: existing.map((ref) => ({ ...ref, lastActiveAt: now })),
          }));

          yield* conversations.arrive(home.id, arrival);
          expect(yield* conversations.ownerOf(arrival.id)).toBeUndefined();
          expect(yield* conversations.claim(home.id, claimed)).toBe(other.id);
          expect((yield* conversations.ownerOf(claimed.id))?.id).toBe(other.id);
          const [inbound, outbound, oldest, thirtyDays, twentyNineDays] = existing;
          const idleDays = [40, 39, 31, 30, 29];
          yield* runtimes.updateThread(home.id, (thread) => ({
            ...thread,
            conversations: existing.map((ref, index) => ({
              ...ref,
              lastActiveAt: now - (idleDays[index] ?? 2) * DAY_MS,
            })),
          }));
          yield* conversations.arrive(home.id, inbound!);
          yield* conversations.reply(home.id, outbound!.id, "I still answer this.", "reply");
          expect(yield* conversations.arrive(other.id, oldest!)).toBe(home.id);

          yield* conversations.arrive(home.id, arrival);
          expect((yield* conversations.ownerOf(arrival.id))?.id).toBe(home.id);
          expect(yield* conversations.ownerOf(oldest!.id)).toBeUndefined();
          expect((yield* conversations.ownerOf(thirtyDays!.id))?.id).toBe(home.id);
          expect((yield* conversations.ownerOf(inbound!.id))?.id).toBe(home.id);
          expect((yield* conversations.ownerOf(outbound!.id))?.id).toBe(home.id);
          expect(yield* conversations.claim(home.id, claimed)).toBe(home.id);
          expect((yield* conversations.ownerOf(claimed.id))?.id).toBe(home.id);
          expect(yield* conversations.ownerOf(thirtyDays!.id)).toBeUndefined();
          const blocked = { id: "topic-at-capacity" };
          yield* conversations.arrive(home.id, blocked);
          expect(yield* conversations.ownerOf(blocked.id)).toBeUndefined();
          expect((yield* conversations.ownerOf(twentyNineDays!.id))?.id).toBe(home.id);
          expect((yield* store.getThread(other.id)).conversations).toBeUndefined();
          expect((yield* store.getThread(home.id)).conversations).toHaveLength(
            CONVERSATIONS_PER_THREAD_MAX,
          );
          yield* conversations
            .reply(home.id, oldest!.id, "Too late.", "idle-reply")
            .pipe(Effect.flip);
          yield* eventually(
            "the host's release and acquisition events",
            Effect.sync(() => ofType(sink.held, "conversation.owner").length >= 5),
          );
          expect(ofType(sink.held, "conversation.owner").map((event) => event.data)).toEqual([
            { conversation: claimed.id, owner: other.id },
            { conversation: oldest!.id },
            { conversation: arrival.id, owner: home.id },
            { conversation: thirtyDays!.id },
            { conversation: claimed.id, owner: home.id },
          ]);
        }).pipe(Effect.provide(serverLayer(sink.url)));
      }),
  );

  it.live(
    "makes room immediately in a legacy thread while keeping the conversations it has used",
    () =>
      Effect.gen(function* () {
        const sink = yield* receiver;
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          yield* store.updateSettings(
            (settings) => applySettingsPatch(settings, { hosting: { enabled: true } }),
            [["hosting", "enabled"]],
          );
          const runtimes = yield* ThreadRuntimes;
          const conversations = yield* Conversations;
          const home = yield* runtimes.create({
            projectRoot: "/work/home",
            checkout: { kind: "main", path: "/work/home" },
          });
          const existing = Array.from({ length: CONVERSATIONS_PER_THREAD_MAX }, (_, index) => ({
            id: `legacy-topic-${index}`,
          }));
          const [messaged, replied, released, kept] = existing;
          yield* runtimes.updateThread(home.id, (thread) => ({
            ...thread,
            conversations: existing,
          }));
          yield* conversations.arrive(home.id, messaged!);
          yield* conversations.reply(home.id, replied!.id, "Still active.", "legacy-reply");
          const arrival = { id: "topic-after-upgrade" };

          yield* conversations.arrive(home.id, arrival);

          expect((yield* conversations.ownerOf(arrival.id))?.id).toBe(home.id);
          expect((yield* conversations.ownerOf(messaged!.id))?.id).toBe(home.id);
          expect((yield* conversations.ownerOf(replied!.id))?.id).toBe(home.id);
          expect(yield* conversations.ownerOf(released!.id)).toBeUndefined();
          expect((yield* conversations.ownerOf(kept!.id))?.id).toBe(home.id);
          expect((yield* store.getThread(home.id)).conversations).toHaveLength(
            CONVERSATIONS_PER_THREAD_MAX,
          );
        }).pipe(Effect.provide(serverLayer(sink.url)));
      }),
  );
});
