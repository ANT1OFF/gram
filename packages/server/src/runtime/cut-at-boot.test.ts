import { describe, expect, it } from "@effect/vitest";
import { ThreadId, TurnId } from "@gram/contracts";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnRecord } from "../persistence/thread-store.ts";
import { CUT_AT_BOOT_KEEP_MS, cutAtBootRecordAt } from "./cut-at-boot.ts";

const turn = (id: string, endedAt: number): TurnRecord => ({
  id: TurnId.make(id),
  threadId: ThreadId.make(`thread-${id}`),
  startedAt: endedAt - 1_000,
  endedAt,
  reason: "interrupted",
});

describe("the record of turns a boot closed", () => {
  it("keeps a boot's cut turns for the next boot until one settles them, and drops stale ones", () => {
    const file = join(mkdtempSync(join(tmpdir(), "cut-at-boot-")), "cut-at-boot.json");
    const now = 10 * CUT_AT_BOOT_KEEP_MS;

    // A brief boot closes a turn and is stopped before it tells of it.
    expect(
      cutAtBootRecordAt(file)
        .merge([turn("a", now)], now)
        .map((t) => t.id),
    ).toEqual(["a"]);

    // The next boot closes nothing itself and still has it, with its own.
    const next = cutAtBootRecordAt(file);
    expect(next.merge([turn("b", now + 5)], now + 5).map((t) => t.id)).toEqual(["a", "b"]);
    next.settle();
    expect(existsSync(file)).toBe(false);
    expect(cutAtBootRecordAt(file).merge([], now + 10)).toEqual([]);

    // One left past the keep window is not told of again.
    cutAtBootRecordAt(file).merge([turn("old", now)], now);
    expect(cutAtBootRecordAt(file).merge([], now + CUT_AT_BOOT_KEEP_MS)).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });
});
