import { describe, expect, it } from "@effect/vitest";
import type { RequestId, Thread, ThreadId, WorkspaceState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { ActingPerson } from "../embedding/person.ts";
import { waitAnswers } from "../embedding/wait-answers.ts";
import { agentCaller, RoutedFor } from "../host/ownership.ts";
import { ownedRuntimes } from "./owned-runtimes.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

const T = "t1" as ThreadId;
const store = {
  getThread: () =>
    Effect.succeed({
      id: T,
      workspaceId: "w1",
      spawnedBy: "t0",
      checkout: { kind: "main", path: "/repo" },
    } as unknown as Thread),
  getWorkspace: () =>
    Effect.succeed({
      workspace: { id: "w1" },
      owner: "ada",
      shared: { name: "Atlas", limits: { workerMode: "default" } },
    } as unknown as WorkspaceState),
};

const answered = (answer: unknown, person: string | undefined, agentOf?: string) => {
  const given: Array<unknown> = [];
  const runtimes = {
    sideChats: {},
    respond: (_id: unknown, _request: unknown, taken: unknown) =>
      Effect.sync(() => void given.push(taken)),
  } as unknown as ThreadRuntimesShape;
  const caller =
    agentOf === undefined ? { person } : agentCaller(undefined, { workspaceId: agentOf as never });
  return ownedRuntimes(runtimes, store, () => undefined)
    .respond(T, "r1" as RequestId, answer as never)
    .pipe(
      Effect.provideService(RoutedFor, caller),
      Effect.provideService(ActingPerson, person),
      Effect.match({ onFailure: () => "refused", onSuccess: () => given[0] }),
    );
};

describe("an answer in a workspace with an owner, on a machine of no one's", () => {
  const always = { kind: "approval", decision: "allow", scope: "session" };

  it.effect("is the owner's whole, another member's for this once, and no other agent's", () =>
    Effect.gen(function* () {
      expect(yield* answered(always, "ada")).toEqual(always);
      expect(yield* answered(always, "bo")).toEqual({ ...always, scope: "once" });
      expect(yield* answered(always, undefined)).toBe("refused");
      expect(yield* answered(always, undefined, "w2")).toBe("refused");
    }),
  );

  it.effect("lets a worker's plan go on in no wider mode than its shared project's limit", () =>
    Effect.gen(function* () {
      const plan = { kind: "plan", decision: "approve" };
      expect(yield* answered({ ...plan, mode: "bypassPermissions" }, "ada")).toEqual({
        ...plan,
        mode: "default",
      });
      // Left out, a plan's approval would go on in acceptEdits.
      expect(yield* answered(plan, "ada")).toEqual({ ...plan, mode: "default" });
    }),
  );

  it.effect("takes a Done to an item of Waiting on you from its owner alone", () =>
    Effect.gen(function* () {
      const waits = waitAnswers({} as never, store as never, undefined)!;
      const may = (person: string) =>
        waits.mayReach(T).pipe(Effect.provideService(RoutedFor, { person }));
      expect([yield* may("ada"), yield* may("bo")]).toEqual([true, false]);
    }),
  );
});
