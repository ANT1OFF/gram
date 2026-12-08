import { AgentKind, PermissionMode, ThreadId } from "@gram/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gatedRoleRefusal } from "./gate-needs.ts";
import {
  admittedForRole,
  gateNeeds,
  gateNeedsReason,
  hasAuto,
  narrowsConnectors,
  workerModelVerdict,
} from "./rules.ts";
import { gateHoldsIn } from "./service/kit.ts";

vi.hoisted(() => vi.stubEnv("GRAM_ROLE_AGENTS", "grok,antigravity"));
afterAll(() => vi.unstubAllEnvs());

describe.each(["antigravity", "grok", "opencode"] as const)(
  "%s admission under the outward gate",
  (agent) => {
    const cases = (["supervised", "publish"] as const).flatMap((autonomy) =>
      PermissionMode.literals.map((mode) => ({ autonomy, mode })),
    );

    it.each(cases)("$autonomy in $mode explains the harness-wide limit", ({ autonomy, mode }) => {
      expect(admittedForRole(agent, "worker")).toBe(true);
      expect(admittedForRole(agent, "orchestrator")).toBe(agent !== "opencode");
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
      const needs = gateNeeds({
        ...input,
        gate: autonomy === "supervised" ? "all" : "irreversible",
      });
      expect(needs).toBe("harness");
      expect(gateNeedsReason("harness", agent, mode)).toMatch(why);
      expect(workerModelVerdict({ ...input, autonomy: "full" })).toEqual({ ok: true });
    });
  },
);

describe("gatedRoleRefusal", () => {
  const spawnedBy = { threadId: ThreadId.make("orchestrator"), feature: "f" };
  const roles = [
    { name: "worker", thread: { spawnedBy } },
    { name: "orchestrator", thread: { role: "orchestrator" as const } },
    { name: "plain", thread: {} },
    { name: "dream", thread: { role: "dream" as const } },
  ];
  const cases = AgentKind.literals.flatMap((agent) =>
    roles.flatMap(({ name, thread }) =>
      ([undefined, "irreversible", "all"] as const).flatMap((gate) =>
        [false, true].map((hooked) => ({ agent, name, thread, gate, hooked })),
      ),
    ),
  );

  it.each(cases)(
    "$agent $name under $gate (hooked $hooked)",
    ({ agent, name, thread, gate, hooked }) => {
      const refused = gatedRoleRefusal({ ...thread, model: { agent, model: "m" } }, gate, hooked);
      const ungateable = agent === "antigravity" || agent === "grok" || agent === "opencode";
      const role = name === "worker" || name === "orchestrator";
      expect(refused !== undefined).toBe(ungateable && role && gate !== undefined);
    },
  );
});

describe("workerModelVerdict under the decision hook", () => {
  it.each(["antigravity", "grok", "opencode", "claude", "codex"] as const)(
    "%s at Full with the hook on",
    (agent) => {
      const verdict = workerModelVerdict({
        model: { agent, model: "synthetic" },
        autonomy: "full",
        mode: "bypassPermissions",
        hasGatewayProfile: true,
        gateReady: true,
        gateHoldsInMode: gateHoldsIn(agent, "bypassPermissions"),
        hooked: true,
      });
      if (agent === "antigravity" || agent === "grok" || agent === "opencode")
        expect(verdict).toMatchObject({
          ok: false,
          reason: expect.stringMatching(/host's policy asks before actions leave the machine/),
        });
      else expect(verdict).toEqual({ ok: true });
    },
  );
});

const verdictUnder = (agent: AgentKind, connectorsNarrowed: boolean) =>
  workerModelVerdict({
    model: { agent, model: "synthetic" },
    autonomy: "full",
    mode: "bypassPermissions",
    hasGatewayProfile: true,
    gateReady: true,
    gateHoldsInMode: gateHoldsIn(agent, "bypassPermissions"),
    connectorsNarrowed,
  });

describe("an OpenCode worker and the workspace's connector set", () => {
  it("is refused under a set that leaves servers out, which its own config would ignore", () => {
    expect(narrowsConnectors({ connectors: { allow: [] } })).toBe(true);
    expect(verdictUnder("opencode", true)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Connectors list can't narrow/),
    });
    expect(narrowsConnectors({ connectors: { deny: [] } })).toBe(false);
    expect(narrowsConnectors({})).toBe(false);
    expect(verdictUnder("opencode", false)).toEqual({ ok: true });
    for (const agent of ["claude", "codex", "antigravity", "grok"] as const)
      expect(verdictUnder(agent, true)).toEqual({ ok: true });
  });

  it("starts in Bypass, having no Auto of its own", () => {
    expect(hasAuto("opencode", { gate: undefined, autoReviewReady: true })).toBe(false);
  });
});
