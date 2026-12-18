import { COMPANION_ALL_WORKSPACES } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { NeedsYouItem } from "@/orchestration/needs-you-items";

import {
  currentChoice,
  orchestratorFor,
  scopedNeeds,
  scopedTasks,
  scopeOf,
} from "./companion-workspace";

const workspace = (id: string, name: string, orchestrator?: string) =>
  ({
    workspace: {
      id,
      name,
      ...(orchestrator === undefined ? {} : { orchestratorThreadId: orchestrator }),
    },
  }) as never;

const gram = workspace("ws-gram", "gram", "o-gram");
const atlas = workspace("ws-atlas", "atlas", "o-atlas");
const idle = workspace("ws-idle", "idle");
const workspaces = [gram, atlas, idle];

const need = (key: string, workspaceId: string | undefined, threadId: string) =>
  ({
    key,
    workspaceId,
    threadId,
    title: key,
    kind: "ask",
    ids: [key],
    where: "x",
  }) as never as NeedsYouItem;

const scope = (input: { all: boolean; linkedId?: string; sendTo?: string }) =>
  scopeOf({
    workspaces,
    all: input.all,
    linkedId: input.linkedId,
    sendTo: input.sendTo,
    viewed: undefined,
  });

describe("the companion's scope", () => {
  it("follows every workspace in All, typing to the last one used, else the linked one", () => {
    expect(scope({ all: true }).followed).toHaveLength(3);
    expect(scope({ all: true }).target).toBe(gram);
    expect(scope({ all: true, linkedId: "ws-atlas" }).target).toBe(atlas);
    expect(scope({ all: true, linkedId: "ws-gram", sendTo: "ws-atlas" }).target).toBe(atlas);
    expect(scope({ all: true, sendTo: "ws-idle" }).target).toBe(gram);
    expect(currentChoice(scope({ all: true }))).toBe(COMPANION_ALL_WORKSPACES);
  });

  it("narrows to one workspace when one is picked", () => {
    const one = scope({ all: false, linkedId: "ws-atlas", sendTo: "ws-gram" });
    expect(one.followed).toEqual([atlas]);
    expect(one.target).toBe(atlas);
    expect(currentChoice(one)).toBe("ws-atlas");
  });
});

describe("scopedNeeds", () => {
  const items = [
    need("a", "ws-gram", "o-gram"),
    need("b", "ws-atlas", "w-atlas"),
    need("c", undefined, "t"),
  ];

  it("gathers everything in All, and only one workspace's when narrowed", () => {
    expect(scopedNeeds(items, scope({ all: true })).map((i) => i.key)).toEqual(["a", "b", "c"]);
    expect(
      scopedNeeds(items, scope({ all: false, linkedId: "ws-atlas" })).map((i) => i.key),
    ).toEqual(["b"]);
  });

  it("keeps each ask on its own thread, so an answer goes back where it came from", () => {
    const merged = scopedNeeds(items, scope({ all: true, sendTo: "ws-gram" }));
    expect(merged.find((i) => i.key === "b")?.threadId).toBe("w-atlas");
  });
});

const ledger = (id: string, at: number) =>
  ({
    features: [
      {
        workers: [
          {
            threadId: id,
            title: id,
            state: "delivered",
            status: "idle",
            lastReport: { summary: "ok", at },
          },
        ],
      },
    ],
  }) as never;

describe("scopedTasks", () => {
  const ledgers = new Map([
    ["ws-gram", ledger("w-gram", 1)],
    ["ws-atlas", ledger("w-atlas", 2)],
  ]);

  it("names each task's workspace in All, newest first, and leaves one workspace's unnamed", () => {
    expect(
      scopedTasks(ledgers, scope({ all: true })).map((t) => [t.id, t.workspace, t.workspaceId]),
    ).toEqual([
      ["w-atlas", "atlas", "ws-atlas"],
      ["w-gram", "gram", "ws-gram"],
    ]);
    const one = scopedTasks(ledgers, scope({ all: false, linkedId: "ws-gram" }));
    expect(one.map((t) => t.id)).toEqual(["w-gram"]);
    expect(one[0]?.workspace).toBeUndefined();
  });
});

describe("orchestratorFor", () => {
  const threads = {
    "w-atlas": { thread: { id: "w-atlas", workspaceId: "ws-atlas" } },
    "w-idle": { thread: { id: "w-idle", workspaceId: "ws-idle" } },
    loose: { thread: { id: "loose" } },
  } as never;
  const talkingTo = "o-gram" as never;

  it("sends a pick about a thread to its own workspace's orchestrator, never another's", () => {
    expect(orchestratorFor("w-atlas" as never, threads, workspaces, talkingTo)).toBe("o-atlas");
    expect(orchestratorFor("o-atlas" as never, threads, workspaces, talkingTo)).toBe("o-atlas");
    expect(orchestratorFor("w-idle" as never, threads, workspaces, talkingTo)).toBeUndefined();
  });

  it("sends a pick about a thread in no workspace to the orchestrator it talks to", () => {
    expect(orchestratorFor("loose" as never, threads, workspaces, talkingTo)).toBe("o-gram");
  });
});
