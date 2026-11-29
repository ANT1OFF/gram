import { describe, expect, it } from "@effect/vitest";
import { limitWaitText } from "./orchestration.ts";

const nov29 = (hour: number) => Date.UTC(2026, 10, 29, hour, 0, 20);

describe("limitWaitText", () => {
  it("says why a worker is held at a limit, since when, and that a resume was refused", () => {
    expect(limitWaitText({ kind: "limit", resumeAt: nov29(80) })).toBe(
      "usage limit, resumes on its own 2026-12-02T08:00Z",
    );
    expect(limitWaitText({ kind: "limit", resumeAt: nov29(80), since: nov29(10) })).toBe(
      "usage limit since 2026-11-29T10:00Z, resumes on its own 2026-12-02T08:00Z",
    );
    expect(
      limitWaitText({ kind: "limit", resumeAt: nov29(80), since: nov29(10), refused: nov29(12) }),
    ).toBe(
      "usage limit since 2026-11-29T10:00Z, resumes on its own 2026-12-02T08:00Z, a resume at 2026-11-29T12:00Z was refused again",
    );
    expect(
      limitWaitText({
        kind: "limit",
        resumeAt: nov29(12) + 30_000,
        since: nov29(10),
        cleared: nov29(12),
      }),
    ).toBe("usage limit since 2026-11-29T10:00Z, no longer applies, resumes 2026-11-29T12:00Z");
  });
});
