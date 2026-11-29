import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_CHARTER, type OrchestratorCharter, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { withoutStaleHeavyStepsSet } from "./service/charter.ts";
import { makeWorkerMachineTools } from "./worker-machines-tool.ts";

const ORCHESTRATOR = "orchestrator" as ThreadId;
const WORKER = "worker" as ThreadId;

/** The `heavy_steps` tool over a workspace whose orchestrator is `ORCHESTRATOR`. */
const heavySteps = (charter: { current: OrchestratorCharter }) =>
  makeWorkerMachineTools({
    sandbox: {
      store: {},
      joined: () => [],
      orchestration: {
        authorityOf: (thread: ThreadId) =>
          Effect.succeed(
            thread === ORCHESTRATOR
              ? { state: { workspace: { id: "ws" }, charter: charter.current } }
              : undefined,
          ),
        editCharter: (
          _id: string,
          compute: (standing: OrchestratorCharter) => OrchestratorCharter,
        ) =>
          Effect.sync(() => {
            charter.current = compute(charter.current);
          }),
      },
    } as never,
    runtimes: {
      status: () => Effect.die("no status is read here"),
      sendNotice: () => Effect.die("no notice is sent here"),
    },
    fallbackWake: { set: () => Effect.die("no wake is set here"), cancel: () => Effect.void },
  }).pipe(Effect.map((tools) => tools.find((each) => each.descriptor.name === "heavy_steps")!));

describe("the orchestrator's heavy_steps", () => {
  it.effect("sets the workspace's choice with no card, recording who set it, when and why", () =>
    Effect.gen(function* () {
      const charter = { current: DEFAULT_CHARTER };
      const tool = yield* heavySteps(charter);
      yield* tool.handle(
        ORCHESTRATOR,
        { value: "grow", reason: "a deadline today" },
        {
          carded: false,
        },
      );
      expect(charter.current).toMatchObject({
        heavySteps: "grow",
        heavyStepsSet: { value: "grow", by: "orchestrator", at: 0, reason: "a deadline today" },
      });
      // Taking turns is what no setting means: it is stored as none, with the record of it.
      yield* tool.handle(
        ORCHESTRATOR,
        { value: "takeTurns", reason: "the deadline passed" },
        {
          carded: false,
        },
      );
      expect(charter.current).not.toHaveProperty("heavySteps");
      expect(charter.current.heavyStepsSet).toMatchObject({ value: "takeTurns" });
    }).pipe(Effect.scoped),
  );

  it.effect("refuses anyone but the workspace's orchestrator", () =>
    Effect.gen(function* () {
      const charter = { current: DEFAULT_CHARTER };
      const tool = yield* heavySteps(charter);
      const refused = yield* Effect.flip(
        tool.handle(WORKER, { value: "grow", reason: "faster" }, { carded: false }),
      );
      expect(String(refused.message)).toContain("orchestrator");
      expect(charter.current).toBe(DEFAULT_CHARTER);
    }).pipe(Effect.scoped),
  );
});

describe("a card that sets heavy steps", () => {
  it("takes the orchestrator's record away, so the row stops naming it", () => {
    const set: OrchestratorCharter = {
      ...DEFAULT_CHARTER,
      heavySteps: "grow",
      heavyStepsSet: { value: "grow", by: "orchestrator", at: 1 },
    };
    expect(withoutStaleHeavyStepsSet(set, [{ key: "workspace.heavySteps" }])).not.toHaveProperty(
      "heavyStepsSet",
    );
    expect(withoutStaleHeavyStepsSet(set, [{ key: "workspace.workersPerMachine" }])).toBe(set);
  });
});
