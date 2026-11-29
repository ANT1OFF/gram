import { describe, expect, it } from "vitest";
import { OFFLINE_LISTED_FOR_MS, offlineTooLong } from "./stale-machines.ts";

const HOUR = 60 * 60_000;

describe("offlineTooLong", () => {
  it("leaves out a worker's machine offline 25 hours, and lists one offline an hour or online", () => {
    expect(offlineTooLong({ onDemand: "worker", offlineFor: 25 * HOUR })).toBe(true);
    expect(offlineTooLong({ onDemand: "worker", offlineFor: HOUR })).toBe(false);
    expect(offlineTooLong({ onDemand: "worker", onlineSince: 1 })).toBe(false);
    expect(offlineTooLong({ onDemand: "worker", offlineFor: OFFLINE_LISTED_FOR_MS })).toBe(false);
  });

  it("always lists a machine a person joined, and a host for a thread or a person", () => {
    expect(offlineTooLong({ offlineFor: 25 * HOUR })).toBe(false);
    expect(offlineTooLong({ onDemand: "personal", offlineFor: 25 * HOUR })).toBe(false);
    expect(offlineTooLong({ onDemand: "thread", offlineFor: 25 * HOUR })).toBe(false);
  });
});
