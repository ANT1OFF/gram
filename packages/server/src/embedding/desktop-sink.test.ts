// A desktop app signed in to a hosted server sends it what waits on the person, only where they
// authorized it: each target takes the asks of the local workspaces chosen for it, as a kind and a
// screened title, through the app, from an outbox of its own. Nothing of another workspace, no
// thread, status or message, and nothing queued for one target ever reaches another.

import { describe, expect, it } from "@effect/vitest";
import {
  type Thread,
  type ThreadId,
  type WaitId,
  type WaitItem,
  type WorkspaceId,
  NotFound,
} from "@gram/contracts";
import { type AsksTarget, minimalAskBatch } from "@gram/contracts/host";
import type { SinkBatch } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { DesktopAsksPortShape } from "./desktop-asks-port.ts";
import { minimalAsks, opaqueIds, runDesktopSinks } from "./desktop-sink.ts";

// A token-shaped string made here, so no credential-looking text is checked in.
const FAKE_TOKEN = ["ghp", "a".repeat(30)].join("_");
const wsA = "ws-a" as WorkspaceId;
const wsB = "ws-b" as WorkspaceId;
const thread = (id: string, workspaceId: WorkspaceId) =>
  ({ id, workspaceId, title: id, model: { agent: "claude", model: "opus" } }) as unknown as Thread;
const tA = thread("thr-a", wsA);
const tB = thread("thr-b", wsB);
const wait = (id: string, resolvedAt?: number): WaitItem => ({
  id: id as WaitId,
  kind: "draft",
  title: `Mail token=${FAKE_TOKEN} https://x.test/s?sig=1`,
  body: "SECRET_BODY",
  copy: "SECRET_COPY",
  link: "https://signed.example/?X-Amz-Signature=SECRET",
  source: "agent",
  createdAt: 1,
  ...(resolvedAt === undefined ? {} : { resolvedAt, resolvedBy: "user" }),
});

const target = (account = "ada"): AsksTarget => ({
  origin: "https://hosted.example",
  server: "Hosted",
  workspaceId: "hw-1",
  workspace: "One",
  account,
  local: [wsA],
});

const eventually = <A>(label: string, check: () => A | undefined | false) =>
  Effect.gen(function* () {
    for (let i = 0; i < 1000; i++) {
      const value = check();
      if (value !== undefined && value !== false) return value;
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(new Error(`timed out waiting for ${label}`));
  });

const world = () => {
  const state = { targets: [target()], offline: false };
  const waits = new Map<string, WaitItem>();
  const sent: Array<{ account: string; batch: SinkBatch }> = [];
  const port: DesktopAsksPortShape = {
    available: true,
    targets: () => Effect.sync(() => state.targets),
    send: (_origin, _workspaceId, account, raw) =>
      Effect.sync(() => {
        if (state.offline) return { ok: false as const, why: "The server didn't answer." };
        const batch = raw as SinkBatch;
        sent.push({ account, batch });
        return { ok: true as const, ack: batch.events.at(-1)!.seq };
      }),
  };
  const store = {
    listThreads: Effect.succeed([tA, tB]),
    listRequests: () => Effect.succeed([]),
    openRequests: Effect.succeed(new Map()),
    listWorkspaces: Effect.succeed([]),
    getWorkspace: (id: WorkspaceId) =>
      Effect.fail(new NotFound({ entity: "workspace", id, message: "none" })),
    listWaits: (threadId: ThreadId) =>
      Effect.succeed(
        [...waits.entries()]
          .filter(([key, item]) => key.startsWith(`${threadId} `) && item.resolvedAt === undefined)
          .map(([, item]) => item),
      ),
    getWait: (threadId: ThreadId, id: WaitId) => Effect.succeed(waits.get(`${threadId} ${id}`)!),
  } as unknown as ThreadStoreShape;
  return { state, waits, sent, port, store };
};

const typesOf = (batches: ReadonlyArray<{ batch: SinkBatch }>) =>
  batches.flatMap(({ batch }) => batch.events.map((event) => event.type));

const run = (w: ReturnType<typeof world>, dataDir?: string) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<never>();
    yield* runDesktopSinks(
      w.port,
      w.store,
      { read: () => Effect.die("no memory") },
      {
        ...(dataDir === undefined ? {} : { dataDir }),
        events: () => Stream.fromQueue(events),
        recheck: Duration.millis(10),
        retryBase: Duration.millis(5),
        retryMax: Duration.millis(20),
      },
    );
    return (event: unknown) => Queue.offer(events, event as never);
  });

describe("a desktop's asks", () => {
  it("name an approval by its tool alone, never its command, input or words", () => {
    const [kept] = minimalAsks(
      new Set([wsA]),
      (id) => `d-${id}`,
    )([
      {
        type: "ask.opened",
        threadId: tA.id,
        workspaceId: wsA,
        data: {
          id: "req-1",
          kind: "approval",
          toolName: "Bash",
          title: "Bash: cat /home/ada/.aws/credentials",
          command: "cat /home/ada/.aws/credentials",
          description: "SECRET_DESCRIPTION",
          input: { command: "SECRET_INPUT" },
        },
      },
    ]);
    expect(kept!.data).toEqual({ id: "d-req-1", kind: "approval", title: "Approval waiting" });
  });

  it.live("go only from the workspaces authorized, as a kind and a fixed title", () =>
    Effect.gen(function* () {
      const w = world();
      const send = yield* run(w);
      yield* eventually("the start", () => w.sent.length > 0);
      w.waits.set("thr-a w-1", wait("w-1"));
      w.waits.set("thr-b w-2", wait("w-2"));
      yield* send({ type: "thread.upsert", thread: tB });
      yield* send({ type: "thread.status", threadId: tA.id, status: "idle" });
      yield* send({ type: "thread.waits", threadId: tB.id, waits: [w.waits.get("thr-b w-2")] });
      yield* send({ type: "thread.waits", threadId: tA.id, waits: [w.waits.get("thr-a w-1")] });
      yield* eventually("the authorized ask", () => typesOf(w.sent).includes("ask.opened"));
      yield* Effect.sleep("50 millis");
      expect(typesOf(w.sent)).toEqual(["sink.started", "ask.opened"]);
      const opened = w.sent
        .flatMap(({ batch }) => batch.events)
        .find((e) => e.type === "ask.opened")!;
      expect(opened.data).toEqual({
        id: expect.stringMatching(/^d-[0-9a-f]{32}$/),
        kind: "wait",
        wait: "draft",
        shown: "r0",
        title: "Action waiting",
      });
      expect(opened.workspaceId).toBe(wsA);
      expect(JSON.stringify(w.sent)).not.toContain("SECRET");
      expect(JSON.stringify(w.sent)).not.toContain("thr-b");
    }),
  );

  it.live(
    "never send what was queued for one target to another, and a target gone takes its outbox",
    () =>
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "gram-desktop-asks-"));
        yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
        const w = world();
        const send = yield* run(w, dir);
        yield* eventually("the start", () => w.sent.length > 0);
        // Offline for Ada's sign-in: an item opens and ends, and both wait in her target's outbox.
        w.state.offline = true;
        w.waits.set("thr-a w-3", wait("w-3"));
        yield* send({ type: "thread.waits", threadId: tA.id, waits: [w.waits.get("thr-a w-3")] });
        w.waits.set("thr-a w-3", wait("w-3", 5));
        yield* send({ type: "thread.waits", threadId: tA.id, waits: [] });
        yield* Effect.sleep("50 millis");
        expect(readdirSync(dir).some((name) => name.startsWith("desktop-asks-"))).toBe(true);
        const ada = readdirSync(dir).find((name) => name.endsWith(".db"))!;

        // Another sign-in is another target: it opens afresh, and never gets Ada's queued rows.
        w.state.targets = [target("bob")];
        w.state.offline = false;
        yield* eventually("Bob's start", () => w.sent.some((each) => each.account === "bob"));
        yield* Effect.sleep("50 millis");
        const bobs = w.sent.filter((each) => each.account === "bob");
        expect(JSON.stringify(bobs)).not.toContain("w-3");
        expect(
          w.sent.some((each) => each.account === "ada" && JSON.stringify(each).includes("w-3")),
        ).toBe(false);
        expect(existsSync(join(dir, ada))).toBe(false);

        // Nowhere authorized: nothing more goes.
        w.state.targets = [];
        yield* Effect.sleep("50 millis");
        const before = w.sent.length;
        w.waits.set("thr-a w-4", wait("w-4"));
        yield* send({ type: "thread.waits", threadId: tA.id, waits: [w.waits.get("thr-a w-4")] });
        yield* Effect.sleep("50 millis");
        expect(w.sent.length).toBe(before);
      }),
  );

  it.live("keep what couldn't go while offline, and send it once the server answers", () =>
    Effect.gen(function* () {
      const w = world();
      const send = yield* run(w);
      yield* eventually("the start", () => w.sent.length > 0);
      w.state.offline = true;
      w.waits.set("thr-a w-5", wait("w-5"));
      yield* send({ type: "thread.waits", threadId: tA.id, waits: [w.waits.get("thr-a w-5")] });
      yield* Effect.sleep("40 millis");
      expect(typesOf(w.sent)).toEqual(["sink.started"]);
      w.state.offline = false;
      yield* eventually("the ask after", () => typesOf(w.sent).includes("ask.opened"));
    }),
  );
});

describe("a desktop's asks from the producer through main", () => {
  const allowed: Readonly<Record<string, ReadonlyArray<string>>> = {
    "sink.started": ["openAsks", "restarted"],
    "ask.opened": ["id", "kind", "wait", "shown", "title"],
    "ask.resolved": ["id", "how", "ending"],
  };

  it.live("carry only the fields allowed, with fixed titles, whatever the thread or ask said", () =>
    Effect.gen(function* () {
      const w = world();
      const outgoing: Array<SinkBatch> = [];
      const viaMain: DesktopAsksPortShape = {
        ...w.port,
        targets: () => Effect.succeed(w.state.targets.map((each) => ({ ...each, local: [wsA] }))),
        send: (origin, workspaceId, account, batch) =>
          Effect.gen(function* () {
            // What main does to each batch before it leaves (`hostedAsks.sendAsks`).
            const sent = minimalAskBatch(batch, [wsA]) as SinkBatch | undefined;
            if (sent === undefined) return { ok: false as const, why: "refused by main" };
            outgoing.push(sent);
            return yield* w.port.send(origin, workspaceId, account, sent);
          }),
      };
      // The thread's own title is free text, as a prompt or a rename leaves it: none of it goes.
      const store = {
        ...w.store,
        listThreads: Effect.succeed([{ ...tA, title: "cat ~/.ssh/id_rsa password: hunter2" }]),
      } as unknown as ThreadStoreShape;
      const events = yield* Queue.unbounded<never>();
      yield* runDesktopSinks(
        viaMain,
        store,
        { read: () => Effect.die("no memory") },
        {
          events: () => Stream.fromQueue(events),
          recheck: Duration.millis(10),
          retryBase: Duration.millis(5),
        },
      );
      yield* eventually("the start", () => outgoing.length > 0);
      w.waits.set("thr-a w-6", wait("w-6"));
      yield* Queue.offer(events, {
        type: "thread.request",
        threadId: tA.id,
        request: {
          kind: "approval",
          id: "req-9",
          toolName: "Bash",
          displayName: "Bash",
          input: { command: "SECRET_INPUT /etc/passwd" },
          suggestions: [],
        },
      } as never);
      yield* Queue.offer(events, {
        type: "thread.waits",
        threadId: tA.id,
        waits: [w.waits.get("thr-a w-6")],
      } as never);
      yield* eventually(
        "both asks",
        () =>
          outgoing.flatMap((batch) => batch.events).filter((e) => e.type === "ask.opened").length >=
          2,
      );
      const sent = outgoing.flatMap((batch) => batch.events);
      for (const event of sent) {
        expect(Object.keys(event).toSorted()).toEqual(["at", "data", "seq", "type"]);
        for (const key of Object.keys(event.data)) expect(allowed[event.type]).toContain(key);
      }
      expect(sent.filter((e) => e.type === "ask.opened").map((e) => e.data["title"])).toEqual([
        "Approval waiting",
        "Action waiting",
      ]);
      const text = JSON.stringify(outgoing);
      for (const leak of ["SECRET", "hunter2", "id_rsa", "passwd", "ws-a", "wt:", "req-9", "Bash"])
        expect(text).not.toContain(leak);
    }),
  );
});

describe("a desktop's ask batch, byte for byte", () => {
  it("is exactly this after the producer and main, whatever the asks held", () => {
    const kept = minimalAsks(
      new Set([wsA]),
      opaqueIds(Buffer.alloc(32, 1), "target-1"),
    )([
      {
        type: "sink.started",
        data: {
          threads: [{ id: "thr-a", title: "secret plans" }],
          openAsks: [{ id: "req-1", shown: "k1" }],
          restarted: true,
        },
      },
      {
        type: "ask.opened",
        threadId: "thr-a",
        workspaceId: wsA,
        actor: { kind: "person", id: "ada" },
        data: {
          id: "req-1",
          kind: "approval",
          toolName: "mcp__acme_secrets__read",
          shown: "k1",
          title: "read /etc/shadow",
          command: "cat /etc/shadow",
        },
      },
      {
        type: "ask.resolved",
        threadId: "thr-a",
        workspaceId: wsA,
        data: {
          id: "wt:thr-a:w-1",
          how: "answered",
          ending: "done",
          answeredBy: "ada",
          proof: { statement: "s" },
        },
      },
    ]);
    const batch = {
      v: 1,
      source: "src-1",
      events: kept.map((event, at) => ({ ...event, seq: at + 1, at: 1_800_000_000_000 })),
    };
    expect(JSON.stringify(minimalAskBatch(batch, [wsA]))).toBe(
      '{"v":1,"source":"src-1","events":[' +
        '{"seq":1,"at":1800000000000,"type":"sink.started","data":{"openAsks":[{"id":"d-6e3fdfcb708e378a3c4955181ace1929","shown":"k1"}],"restarted":true}},' +
        '{"seq":2,"at":1800000000000,"type":"ask.opened","data":{"id":"d-6e3fdfcb708e378a3c4955181ace1929","kind":"approval","shown":"k1","title":"Approval waiting"}},' +
        '{"seq":3,"at":1800000000000,"type":"ask.resolved","data":{"id":"d-03dd9577dce933db4f36fea99a2b24ce","how":"answered","ending":"done"}}]}',
    );
  });
});
