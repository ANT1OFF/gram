import { describe, expect, it } from "@effect/vitest";
import { ThreadNotFound, type GramUIMessage, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CAPTURE_ORPHAN_MS,
  captureFiles,
  capturesByTurn,
  copyForkedAttachments,
  isCaptureFile,
  makeAttachments,
  sweepCaptures,
} from "./attachments.ts";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { attachmentHandlers } from "../rpc/handlers/attachments.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const t1 = "t1" as ThreadId;

const withDir = async (f: (dir: string) => Promise<void>) => {
  const dir = join(mkdtempSync(join(tmpdir(), "gram-captures-")), "attachments");
  mkdirSync(join(dir, t1, "captures"), { recursive: true });
  try {
    await f(dir);
  } finally {
    rmSync(join(dir, ".."), { recursive: true, force: true });
  }
};

const capture = (dir: string, name: string, ageMs = 0) => {
  const path = join(dir, t1, "captures", name);
  writeFileSync(path, PNG);
  const at = (Date.now() - ageMs) / 1000;
  utimesSync(path, at, at);
  return path;
};

const said = (id: string, turnId: string, path: string): GramUIMessage => ({
  id,
  role: "user",
  metadata: { turnId: turnId as never },
  parts: [{ type: "file", mediaType: "image/png", url: pathToFileURL(path).href }],
});

describe("companion captures", () => {
  it.effect("are stored apart from the thread's other files", () =>
    Effect.gen(function* () {
      const dir = join(mkdtempSync(join(tmpdir(), "gram-captures-")), "attachments");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(join(dir, ".."), { recursive: true, force: true })),
      );
      const attachments = yield* makeAttachments({
        dir,
        threadExists: (threadId) =>
          threadId === t1 ? Effect.void : Effect.fail(new ThreadNotFound({ threadId })),
        closedThreads: Stream.empty,
      });
      const upload = { threadId: t1, mediaType: "image/png", data: PNG.toString("base64") };
      const picture = yield* attachments.upload({ ...upload, name: "Firefox.png", capture: true });
      const pasted = yield* attachments.upload({ ...upload, name: "pasted.png" });
      expect(picture.path.startsWith(join(dir, t1, "captures"))).toBe(true);
      expect(isCaptureFile(picture.path)).toBe(true);
      expect(isCaptureFile(pasted.path)).toBe(false);
    }),
  );

  it("are deleted once the turn that carried them has finished, and not before", () =>
    withDir(async (dir) => {
      const old = CAPTURE_ORPHAN_MS * 2;
      const finished = capture(dir, "finished.png", old);
      const queued = capture(dir, "queued.png", old);
      const running = capture(dir, "running.png", old);
      const orphan = capture(dir, "orphan.png", old);
      const sending = capture(dir, "sending.png");
      const byTurn = capturesByTurn(
        [said("m1", "ended", finished), said("m2", "open", running)],
        new Set(["ended"]),
      );
      const removed = await Effect.runPromise(
        sweepCaptures(
          await captureFiles(dir, t1),
          { queued: new Set([queued]), ...byTurn },
          Date.now(),
        ),
      );
      expect(removed).toBe(2);
      expect(existsSync(finished)).toBe(false);
      expect(existsSync(orphan)).toBe(false);
      expect(existsSync(queued)).toBe(true);
      expect(existsSync(running)).toBe(true);
      expect(existsSync(sending)).toBe(true);
    }));

  it.live("outlast the idle that opens a usage-limit wait, and go once it is over", () =>
    Effect.gen(function* () {
      const dataDir = mkdtempSync(join(tmpdir(), "gram-captures-wait-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(dataDir, { recursive: true, force: true })),
      );
      let waiting = true;
      let picture = "";
      const layer = Layer.mergeAll(
        EventHub.layer,
        ServerConfig.layer({ ...TEST_CONFIG, dataDir }),
        Layer.succeed(ThreadStore, {
          getSettings: Effect.succeed({ companion: { keepCaptures: false } }),
          getThread: () => Effect.succeed(waiting ? { limitWait: { kind: "limit" } } : {}),
          listQueue: () => Effect.succeed([]),
          listTurns: () => Effect.succeed([{ id: "turn1", endedAt: 5 }]),
          messagesWithParts: () =>
            Effect.succeed([
              {
                id: "m1",
                role: "user",
                metadata: { turnId: "turn1" },
                parts: [{ type: "file", mediaType: "image/png", url: pathToFileURL(picture).href }],
              },
            ]),
        } as never),
        Layer.succeed(ThreadRuntimes, { liveMessages: () => Effect.succeed([]) } as never),
      );
      yield* Effect.gen(function* () {
        const hub = yield* EventHub;
        const handlers = yield* attachmentHandlers;
        const upload = { threadId: t1, mediaType: "image/png", data: PNG.toString("base64") };
        picture = (yield* handlers["attachment.upload"]({
          ...upload,
          name: "Firefox.png",
          capture: true,
        })).path;
        yield* hub.publish({ type: "thread.status", threadId: t1, status: "idle" });
        yield* Effect.sleep("300 millis");
        expect(existsSync(picture)).toBe(true);

        waiting = false;
        yield* hub.publish({ type: "thread.status", threadId: t1, status: "idle" });
        for (let i = 0; i < 200 && existsSync(picture); i++) yield* Effect.sleep("10 millis");
        expect(existsSync(picture)).toBe(false);
      }).pipe(Effect.provide(layer));
    }),
  );

  it("are not copied into a fork", () =>
    withDir(async (dir) => {
      const t2 = "t2" as ThreadId;
      const picture = capture(dir, "ab-Firefox.png");
      const messages: ReadonlyArray<GramUIMessage> = [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "file", mediaType: "image/png", url: pathToFileURL(picture).href }],
        },
      ];
      const changed = await Effect.runPromise(copyForkedAttachments(dir, t1, t2, messages));
      expect(JSON.stringify(changed)).not.toContain(join(dir, t1));
      expect(existsSync(join(dir, t2, "captures", "ab-Firefox.png"))).toBe(false);
      expect(existsSync(join(dir, t2))).toBe(false);
    }));
});
