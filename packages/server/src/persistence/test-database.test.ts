import * as Effect from "effect/Effect";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { worldDatabaseSeeder } from "./test-database.ts";

it("reuses only the empty migrated image across workers and preserves live stores", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gram-seed-"));
  try {
    const file = join(directory, "first.db");
    const next = join(directory, "next.db");
    const start = worldDatabaseSeeder(directory);
    await Effect.runPromise(start(file));
    const empty = readFileSync(file);
    const db = new DatabaseSync(file);
    try {
      db.exec("CREATE TABLE first_only (id INTEGER)");
    } finally {
      db.close();
    }

    // A separate loader has no memory of the first one. A fresh migration
    // would generate a different random threads_version token.
    const another = worldDatabaseSeeder(directory);
    await Effect.runPromise(another(next));
    expect(readFileSync(next).equals(empty)).toBe(true);
    const changed = readFileSync(file);
    expect(changed.equals(empty)).toBe(false);
    await expect(Effect.runPromise(another(file))).rejects.toThrow(/EEXIST/);
    expect(readFileSync(file).equals(changed)).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
