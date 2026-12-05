import { PermissionMode } from "@gram/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { admittedForRole, gateNeeds, gateNeedsReason, workerModelVerdict } from "./rules.ts";
import { gateHoldsIn } from "./service/kit.ts";

vi.hoisted(() => vi.stubEnv("GRAM_ROLE_AGENTS", "grok,antigravity"));
afterAll(() => vi.unstubAllEnvs());

describe.each(["antigravity", "grok"] as const)("%s admission under the outward gate", (agent) => {
  const cases = (["supervised", "publish"] as const).flatMap((autonomy) =>
    PermissionMode.literals.map((mode) => ({ autonomy, mode })),
  );

  it.each(cases)("$autonomy in $mode explains the harness-wide limit", ({ autonomy, mode }) => {
    expect(admittedForRole(agent, "worker")).toBe(true);
    expect(admittedForRole(agent, "orchestrator")).toBe(true);
    const input = {
      model: { agent, model: "synthetic" },
      autonomy,
      mode,
      hasGatewayProfile: false,
      gateHoldsInMode: gateHoldsIn(agent, mode),
    };
    const why = /cannot enforce.*approval.*connector/i;
    expect(workerModelVerdict(input)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(why),
    });
    const needs = gateNeeds({ ...input, gate: autonomy === "supervised" ? "all" : "irreversible" });
    expect(needs).toBe("harness");
    expect(gateNeedsReason("harness", agent, mode)).toMatch(why);
    expect(workerModelVerdict({ ...input, autonomy: "full" })).toEqual({ ok: true });
  });
});
