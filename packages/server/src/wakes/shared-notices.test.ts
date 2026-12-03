import { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { replacedNotices } from "../shared/replaced-notice.ts";
import { tellSharedNotice } from "./shared-notices.ts";

describe("a notice about a thread's own write", () => {
  it("goes to that thread as Gram's, and to the orchestrator", async () => {
    const workspaceId = WorkspaceId.make("ws-1");
    const writer = ThreadId.make("t-writer");
    const [notice] = replacedNotices(workspaceId, HostId.make("m-1"), writer, [
      { path: "frames/a.png", replaced: "a".repeat(64) },
    ]);
    const toThreads: Array<{ threadId: string; text: string; author: unknown }> = [];
    const notes: string[] = [];
    await Effect.runPromise(
      tellSharedNotice(
        {
          listWorkspaces: Effect.succeed([
            { workspace: { id: workspaceId, name: "W", orchestratorThreadId: undefined } },
          ]),
          addNote: (_: unknown, note: string) => Effect.sync(() => void notes.push(note)),
        } as never,
        { publish: () => Effect.void, publishTo: () => Effect.void },
        notice!,
        {
          sendNotice: (threadId, _key, input) =>
            Effect.sync(() => {
              toThreads.push({ threadId, text: input.text, author: input.author });
              return "sent" as never;
            }),
        },
      ),
    );
    expect(toThreads).toEqual([
      {
        threadId: writer,
        text: expect.stringContaining("<shared>/frames/a.png"),
        author: "server",
      },
    ]);
    expect(toThreads[0]!.text).toContain("shared_restore");
    expect(notes).toEqual([expect.stringContaining("<shared>/frames/a.png")]);
  });
});
