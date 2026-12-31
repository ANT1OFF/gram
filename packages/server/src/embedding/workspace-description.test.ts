import { expect, it } from "vitest";
import { fittedDescription } from "./workspace-description.ts";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const many = (count: number) =>
  Array.from({ length: count }, (_, id) => ({ id, text: "å".repeat(50) }));
const description = {
  id: "w1",
  projects: [{ id: "p1" }],
  settings: { workerBriefFooter: "short", browserSites: "x".repeat(3000), maxConcurrentWorkers: 3 },
  routines: many(2),
  features: many(5),
  heldBriefs: many(40),
};

it("leaves a description that fits as it is", () => {
  expect(fittedDescription(description)).toEqual({ description });
});

it("cuts held briefs first, from their end, and counts them", () => {
  const max = bytes(description) - 1000;
  const fitted = fittedDescription(description, max);
  expect(bytes(fitted.description)).toBeLessThanOrEqual(max);
  const kept = fitted.description["heldBriefs"] as ReadonlyArray<unknown>;
  expect(kept).toEqual(description.heldBriefs.slice(0, kept.length));
  expect(fitted.leftOut).toEqual({ heldBriefs: 40 - kept.length });
  expect(fitted.description).toMatchObject({ features: description.features });
});

it("names a setting it had to leave out, so what is sent always fits", () => {
  const fitted = fittedDescription(description, 500);
  expect(bytes(fitted.description)).toBeLessThanOrEqual(500);
  expect(fitted.leftOut).toEqual({
    heldBriefs: 40,
    features: 5,
    routines: 2,
    projects: 1,
    settings: ["browserSites"],
  });
  expect(fitted.description["settings"]).toEqual({
    workerBriefFooter: "short",
    maxConcurrentWorkers: 3,
  });
});
