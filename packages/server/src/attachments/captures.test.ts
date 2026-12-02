import { describe, expect, it } from "@effect/vitest";
import { ThreadNotFound, type GramUIMessage, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CAPTURE_SENDING_MS,
  copyForkedAttachments,
  isCaptureFile,
  makeAttachments,
  sweepCaptures,
} from "./attachments.ts";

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

  it("are deleted once their turn ends, except one still queued or still being sent", () =>
    withDir(async (dir) => {
      const old = CAPTURE_SENDING_MS * 2;
      const taken = capture(dir, "taken.png", old);
      const queued = capture(dir, "queued.png", old);
      const orphan = capture(dir, "orphan.png", old);
      const sending = capture(dir, "sending.png");
      const sentNow = capture(dir, "sent-now.png");
      const removed = await Effect.runPromise(
        sweepCaptures(
          dir,
          t1,
          { queued: new Set([queued]), sent: new Set([taken, sentNow]) },
          Date.now(),
        ),
      );
      expect(removed).toBe(3);
      expect(existsSync(taken)).toBe(false);
      expect(existsSync(orphan)).toBe(false);
      expect(existsSync(sentNow)).toBe(false);
      expect(existsSync(queued)).toBe(true);
      expect(existsSync(sending)).toBe(true);
    }));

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
