import { describe, expect, it } from "vitest";
import { HostId } from "@gram/contracts/core";
import { makeComputeIncidents } from "./compute-incidents.ts";
import type { HostConnection } from "./protocol.ts";

const id = HostId.make("fixture-host");
const connection = {} as HostConnection;

const afterLoss = (now: number) => {
  let at = 300_000;
  const incidents = makeComputeIncidents(() => at);
  incidents.lost(id, connection, 100_000);
  at = now;
  return incidents;
};

const incidentAt = (at: number) => ({ kind: "oom-killed", generation: 1, at }) as const;

describe("provider incident timestamps", () => {
  it.each([209_999, 390_001])("rejects %d, just beyond either side of the loss window", (at) => {
    const incidents = afterLoss(400_000);
    incidents.said(id, incidentAt(at));
    expect(incidents.of(id, connection)).toBeUndefined();
  });

  it.each([210_000, 390_000])("accepts %d, at either edge of the loss window", (at) => {
    const incidents = afterLoss(400_000);
    incidents.said(id, incidentAt(at));
    expect(incidents.of(id, connection)).toEqual(incidentAt(at));
  });

  it("rejects a timestamp past the receiver's clock", () => {
    const incidents = afterLoss(310_000);
    incidents.said(id, incidentAt(310_001));
    expect(incidents.of(id, connection)).toBeUndefined();
  });

  it("can attach a late report to the departure only when the incident predates the redial", () => {
    const incidents = afterLoss(330_000);
    const redialAt = 320_000;
    incidents.said(id, incidentAt(redialAt), redialAt);
    expect(incidents.of(id, connection)).toBeUndefined();
    incidents.said(id, incidentAt(redialAt - 1), redialAt);
    expect(incidents.of(id, connection)).toEqual(incidentAt(redialAt - 1));
  });
});
