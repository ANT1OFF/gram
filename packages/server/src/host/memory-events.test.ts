import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readMemoryEvents } from "./memory-events.ts";

describe("the Linux cgroup memory counter", () => {
  it("reads the cgroup the host belongs to and counts only killed processes", async () => {
    const root = mkdtempSync(join(tmpdir(), "gram-memory-events-"));
    try {
      const membership = join(root, "membership");
      const scope = join(root, "worker");
      const events = join(scope, "memory.events");
      mkdirSync(scope);
      writeFileSync(membership, "0::/worker\n");
      writeFileSync(events, "max 931\noom 10\noom_kill 3\noom_group_kill 2\n");
      const before = await readMemoryEvents(membership, root);
      expect(before?.oomKills).toBe(3);
      writeFileSync(events, "max 931\noom 12\noom_kill 4\n");
      expect(await readMemoryEvents(membership, root)).toEqual({ ...before, oomKills: 4 });
      writeFileSync(events, "max 931\noom 12\n");
      expect(await readMemoryEvents(membership, root)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
