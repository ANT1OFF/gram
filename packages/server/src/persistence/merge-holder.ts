import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { SqlClient } from "../platform/unstable.ts";
import { MergeDecisionUnrecorded } from "./pr-merge-decisions.ts";

const lock = (path: string) => {
  const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(path, { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
};

const release = (db: DatabaseSync, path: string) => {
  db.close();
  try {
    unlinkSync(path);
  } catch {
    return;
  }
};

/**
 * Each store holds a distinct SQLite lock from its first merge approval until shutdown.
 * A restart can reuse a PID but cannot inherit that lock. Probing never waits for a live
 * holder. Only a successful exclusive acquisition proves that the old scope ended.
 */
export const mergeHolder = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const database = (yield* sql<{ name: string; file: string }>`PRAGMA database_list`.pipe(
      Effect.orDie,
    )).find((row) => row.name === "main");
    const id = randomUUID();
    const pathFor = (key: string) => `${database?.file}.merge-${key}.lock`;
    const path = pathFor(id);
    let held: DatabaseSync | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (held !== undefined) release(held, path);
      }),
    );
    return {
      acquire: Effect.try({
        try: () => {
          if (database === undefined) throw new Error("missing database");
          if (database.file !== "") held ??= lock(path);
          return id;
        },
        catch: () =>
          new MergeDecisionUnrecorded({
            message: "Gram couldn't reserve the merge approval for this server.",
          }),
      }),
      gone: (other: string) => {
        if (
          other === id ||
          !database?.file ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(other)
        )
          return false;
        try {
          const candidate = pathFor(other);
          release(lock(candidate), candidate);
          return true;
        } catch {
          return false;
        }
      },
    };
  });
