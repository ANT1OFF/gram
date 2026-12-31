import { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import type { SharedNotice } from "../shared/limit-notices.ts";
import { replacedNotices } from "../shared/replaced-notice.ts";
import { ofThread } from "../persistence/words-sources.ts";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { SharedFolders } from "../shared/shared-folders.ts";
import { SharedNoticesLive, tellSharedNotice } from "./shared-notices.ts";

const workspaceId = WorkspaceId.make("ws-1");
const writer = ThreadId.make("t-writer");
const threads = [
  { id: writer, workspaceId },
  { id: ThreadId.make("t-other"), workspaceId },
  { id: ThreadId.make("t-elsewhere"), workspaceId: WorkspaceId.make("ws-2") },
];

const told = async (notice: SharedNotice) => {
  const toThreads: Array<{ threadId: string; text: string; author: unknown }> = [];
  const notes: string[] = [];
  const quiet: string[] = [];
  let holds: unknown;
  await Effect.runPromise(
    tellSharedNotice(
      {
        listWorkspaces: Effect.succeed([
          { workspace: { id: workspaceId, name: "W", orchestratorThreadId: "t-lead" } },
        ]),
        addNote: (_: unknown, note: string, _why: unknown, _key: unknown, words: unknown) =>
          Effect.sync(() => {
            notes.push(note);
            holds = words;
          }),
        noteQuietly: (_: unknown, note: string) => Effect.sync(() => void quiet.push(note)),
      } as never,
      { publish: () => Effect.void, publishTo: () => Effect.void },
      notice,
      {
        sendNotice: (threadId, _key, input) =>
          Effect.sync(() => {
            toThreads.push({ threadId, text: input.text, author: input.author });
            return "sent" as never;
          }),
      },
      Effect.succeed(threads),
    ),
  );
  return { toThreads, notes, quiet, holds };
};

it("keeps the tidy line for whatever digest comes next", async () => {
  const { notes, quiet } = await told({
    workspaceId,
    kind: "tidy",
    level: "news",
    title: "Shared folder: worth tidying",
    text: "Tidy it",
  });
  expect(notes).toEqual([]);
  expect(quiet).toEqual(["Tidy it"]);
});

describe("a notice about a thread's own write", () => {
  it("goes to that thread as Gram's, and to the orchestrator", async () => {
    const [notice] = replacedNotices(workspaceId, HostId.make("m-1"), writer, [
      { path: "frames/a.png", replaced: "a".repeat(64) },
    ]);
    const { holds, notes, toThreads } = await told(notice!);
    expect(toThreads).toEqual([
      {
        threadId: writer,
        text: expect.stringContaining("<shared>/frames/a.png"),
        author: "server",
      },
    ]);
    expect(toThreads[0]!.text).toContain("shared_restore");
    expect(notes).toEqual([expect.stringContaining("<shared>/frames/a.png")]);
    // The file's name is that thread's, and whoever wrote there may have given it.
    expect(holds).toEqual([ofThread("t-lead"), ofThread(writer)]);
  });
});

describe("a notice that knows no writer", () => {
  const notice = { workspaceId, level: "news", title: "T", text: "Held: run-this.env" } as const;

  it("may name a file any thread of the workspace made", async () => {
    expect((await told({ ...notice, kind: "held" })).holds).toEqual([
      ofThread("t-lead"),
      ofThread(writer),
      ofThread("t-other"),
    ]);
  });

  it("holds nobody's words where it names no file", async () => {
    expect((await told({ ...notice, kind: "bytes" })).holds).toEqual([]);
  });
});

it("hands on every thread there is to a notice from the folder itself", async () => {
  const held = Promise.withResolvers<unknown>();
  const live = SharedNoticesLive.pipe(
    Layer.provide([
      Layer.succeed(SharedFolders, {
        notices: Stream.make({
          workspaceId,
          kind: "held",
          level: "news",
          title: "T",
          text: "Held",
        }),
      } as never),
      Layer.succeed(Orchestration, {
        listWorkspaces: Effect.succeed([{ workspace: { id: workspaceId, name: "W" } }]),
        addNote: (...[, , , , holds]: ReadonlyArray<unknown>) =>
          Effect.sync(() => held.resolve(holds)),
      } as never),
      Layer.succeed(EventHub, {
        publish: () => Effect.void,
        publishTo: () => Effect.void,
      } as never),
      Layer.succeed(ThreadStore, { listThreads: Effect.succeed(threads) } as never),
    ]),
  );
  const holds = await Effect.runPromise(
    Effect.andThen(
      Layer.build(live),
      Effect.promise(() => held.promise),
    ).pipe(Effect.scoped),
  );
  expect(holds).toEqual([ofThread(writer), ofThread("t-other")]);
});
