// A desktop app signed in to a hosted server sends it what waits on the person, only where they
// authorized it: each target takes the asks of the local workspaces chosen for it, as a kind and a
// screened title, through the app, from an outbox of its own. Nothing of another workspace, no
// thread, status or message, and nothing queued for one target ever reaches another.

import { describe, expect, it } from "@effect/vitest";
import {
  type AsksTarget,
  type SinkBatch,
  type Thread,
  type ThreadId,
  type WaitId,
  type WaitItem,
  type WorkspaceId,
  NotFound,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { DesktopAsksPortShape } from "./desktop-asks-port.ts";
import { minimalAsks, runDesktopSinks } from "./desktop-sink.ts";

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
  it("name an approval by its tool and thread alone, never its command, input or words", () => {
    const [kept] = minimalAsks(
      new Set([wsA]),
      () => "Release prep",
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
    expect(kept!.data).toEqual({
      id: "req-1",
      kind: "approval",
      title: "Approve Bash in Release prep",
    });
  });

  it.live("go only from the workspaces authorized, as a kind and a screened title", () =>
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
        id: "wt:thr-a:w-1",
        kind: "wait",
        wait: "draft",
        shown: "r0",
        title: "A draft to send in thr-a",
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
