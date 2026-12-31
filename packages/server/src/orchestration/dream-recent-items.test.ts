import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_CHARTER,
  type Thread,
  type ThreadId,
  type WorkspaceId,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { countActivity, makePlanRecent } from "./dream-recent-items.ts";
import type { OrchestrationMemoryShape } from "./memory.ts";

const memory = {
  versions: () => Effect.succeed([]),
  list: () => Effect.succeed([]),
} as unknown as OrchestrationMemoryShape;

/** Two workspaces over one project, each with a finished worker, and a conversation in neither. */
const twoOverOne = (owners: { readonly mine?: string; readonly theirs?: string } | "alone") =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "synthetic" });
    const workspace = (id: string, owner: string | undefined) => {
      const state: WorkspaceState = {
        workspace: {
          id: id as WorkspaceId,
          name: id,
          projectIds: [project.id],
          homeProjectId: project.id,
          createdAt: 0,
        },
        ...(owner === undefined ? {} : { owner }),
        charter: DEFAULT_CHARTER,
      };
      return Effect.as(store.putWorkspace(state), state);
    };
    const given = owners === "alone" ? {} : owners;
    const mine = yield* workspace("w-mine", given.mine);
    if (owners !== "alone") yield* workspace("w-theirs", given.theirs);
    const finished = (title: string, rest: Partial<Thread>) =>
      store.insertThread({
        id: `t-${title}` as ThreadId,
        projectId: project.id,
        title,
        userNamed: false,
        model: { agent: "claude", model: "default" },
        mode: "default",
        checkout: { kind: "main", path: "/synthetic/repo" },
        labels: [],
        pinned: false,
        parked: false,
        unread: false,
        createdAt: 0,
        lastActivityAt: 5,
        completedAt: 5,
        completedReason: "agent",
        ...rest,
      });
    yield* finished("my-worker", { workspaceId: "w-mine" as WorkspaceId });
    yield* finished("their-worker", { workspaceId: "w-theirs" as WorkspaceId });
    yield* finished("loose-chat", {});
    const { recent, plan } = yield* makePlanRecent(store, memory)(mine, "v1");
    expect((yield* countActivity(store, mine)).threads).toBe(plan.threads);
    return ["my-worker", "their-worker", "loose-chat"].filter((title) =>
      recent.text.includes(title),
    );
  }).pipe(Effect.provide(clonedTestStore.pipe(Layer.orDie)));

describe("the finished threads a memory update reads", () => {
  it.effect.each([
    ["alone", ["my-worker", "loose-chat"]],
    [{}, ["my-worker"]],
    [{ mine: "ada", theirs: "bo" }, ["my-worker"]],
  ] as const)(
    "are the workspace's own, and loose ones where the project is its alone: %j",
    ([owners, read]) =>
      Effect.gen(function* () {
        expect(yield* twoOverOne(owners)).toEqual(read);
      }),
  );
});
