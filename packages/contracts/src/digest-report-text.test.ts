import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { serializeDigest } from "./digest-text.ts";
import { OrchestrationDigest, WorkerReport } from "./orchestration.ts";
import { expectRoundTrip } from "./test-utils.ts";

const decode =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (value: unknown): A =>
    Schema.decodeUnknownSync(schema)(value);

it("keeps bounded report evidence whole ahead of a clipped prose excerpt", () => {
  const evidence = {
    headSha: "a".repeat(40),
    gate: "passed " + "g".repeat(153),
    pr: "https://github.com/acme/shop/pull/12",
    nextStep: "n".repeat(240),
  };
  const evidenceReport = decode(WorkerReport)({
    threadId: "w",
    state: "done",
    summary: "prose ".repeat(150),
    evidence,
    at: 1,
  });
  expectRoundTrip(WorkerReport, evidenceReport);
  const text = serializeDigest(
    decode(OrchestrationDigest)({
      kind: "orchestration",
      variant: "digest",
      generation: 2,
      workspaceId: "w1",
      workspaceName: "Shop",
      reasons: [],
      changes: [],
      reports: [
        { ...Schema.encodeSync(WorkerReport)(evidenceReport), title: "Worker", feature: "test" },
      ],
      features: [],
      budget: { liveWorkers: 1, maxConcurrentWorkers: 4, costUsdToday: 0 },
      notes: [],
    }),
  );
  expect(text).toContain(`head SHA: ${evidence.headSha}`);
  expect(text).toContain(`gate: ${evidence.gate}`);
  expect(text).toContain(`PR: ${evidence.pr}`);
  expect(text).toContain(`next step: ${evidence.nextStep}`);
  expect(text.indexOf("head SHA:")).toBeLessThan(text.indexOf("prose prose"));
  // A done report is the orchestrator's to act on: quoted whole.
  expect(text).toContain("prose ".repeat(150).trim());
  expect(text).not.toContain("Excerpt only");
  for (const over of [
    { headSha: "oops" },
    { gate: "g".repeat(161) },
    { nextStep: "n".repeat(241) },
  ]) {
    expect(() =>
      decode(WorkerReport)({ ...evidenceReport, evidence: { ...evidence, ...over } }),
    ).toThrow();
  }
});
