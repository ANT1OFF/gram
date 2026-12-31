import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { SqlClient, SqlStatement } from "../platform/unstable.ts";
import { migrations } from "./migrations.ts";

/**
 * What each shipped migration sends to SQLite, as a sha256, so editing one fails here. A database
 * that already ran a migration never runs it again, so an edit reaches only new installs and the
 * two drift apart. What is hashed is every statement the migration runs on a database the ones
 * before it made (seeded below), its whitespace collapsed, with its parameters: reformatting the
 * source changes nothing, while a change to its SQL, to a helper it calls from another module, or
 * to what it writes from the seeded rows does.
 */
const FROZEN: Readonly<Record<string, string>> = {
  "0001_baseline": "c171a9d7ac75648990785de5f588f50c9014bd7739a2e2a9b33710b34016f954",
  "0002_merge_freezes": "767e417a0b21fc3f1a635ee127029cb0d43cc507a5abfce08546412a526e2697",
  "0003_message_receipts": "c0cd69da5532e47703d077f81371ae6f130ee40ff1ecc6d9231340ac43fc43b9",
  "0004_merge_fences": "081168086183a68dd3065870ee0a59d341f3f4a7fd6641ecf178961c3ac69aa9",
  "0005_usage_limit_history": "31b268ef49d09c974ef4c788144cd29b700a37ae45b4ebd7a32d6fa813c3fd09",
  "0006_message_parts": "a6f1e1d8d6496474be96ac2c50167d7893cd3b182cf546d5606de2e09ecb5134",
  "0007_hosts": "262b1261254b8300e98a7b7be8cedd5d16174f0c99d9d0ab8d893ef5dab5bf7e",
  "0008_actor_events": "fd00e33319180376ce5a8fb8e490eda4eb229fc3e731673dad9a82ce54554ce9",
  "0009_queue_actor": "384a2ccd576a3b1127ac8a072594062723a65e99e54e3645461a80e009caa686",
  "0010_person_settings": "a7c43d96ace19eb231a2c212e66ebf90d231bade9d71e33eceac1a6e7fda25e2",
  "0011_wait_person": "2274e7552eafeb31c5bd51fda2afed6d4211eba983f48c7720f8cd7180d3dc49",
  "0012_user_messages": "acb359fb0f9ac6f7124a1fb65e7a789a8b7910e049684a05c9c8c9b572159142",
  "0013_actor_names": "55124252eb559ca5cf9a90e049a56786ae4fd82219625b87459980169cf5ef89",
  "0014_folder_trust": "d38b2435729f5cfacdc7808b533b1d0a86021b0a38b3ccf1b102907f2e0028fc",
  "0015_private_readers": "52d9983659f1da1bf257e568db5111885097d061716e5d2bcb8152078e7f5fa5",
  "0016_workspace_holders": "d3e552abc81efee34cc91b02af6649d55ab7af818f0364290005620c71940ca2",
  "0017_project_origins": "3830c5416bb29df89d873bf3b010e26281f0789bb8553e13b4d7d0e8688d4a5c",
  "0018_dream_cursors": "52997fe24097b44acbbdfd7d7e10c6bb4abf71444e9d4307f6e1cd080c50d8c9",
  "0019_graduated_settings": "bc3ac58d3cd3805fc09d05cb66100c41a24e00149f436316dc723b543d4d30de",
  "0020_wait_wakes": "b808a530c8f78d0494ef767cdca4603df3bd94938488b2a01eaaaba4259b1d79",
  "0021_shared_log": "893431e576b0fe122a6fa86137a83dff7bc808f586af597ab8f0086c90c40d14",
  "0022_shared_reads": "f0cdd076a82aeb0a5e39b57229d9051f3faef8d97f3aa4a50092fd89bc3aeca4",
  "0023_shared_log_cause": "b9269208fa441280f2a9cae618e483ca496121b15c11e85b976869736d7e58dc",
  "0024_usage_every_agent": "7e1c5c23fe1ad39daebe991a50ed1737a34ba26a46e12a762fd1779ef24c1045",
  "0025_pr_merge_decisions": "97ee3e67f942fb36780c399429b0a15ba1bf3c3b9cf064d46e948b083bd04545",
  "0026_pr_merge_requests": "27ce2bc4c6246c12c6d186efe86c065a8b49572f75711f81987843517de320d8",
  "0027_merge_writer_cutover": "8aa587b45e2cd71734f7bdf5c90a5ed950b0695e1d3c4b60ac27de5131fb8d6e",
  "0028_pr_creations": "480210e393c61d03c8315fc41fca5b4cdbe03a72a5ec9716c3a09c82db76d461",
  "0029_default_attempts": "55291aa53c5351d200b51d7804f16b451bbdf1deb2300a6de05a490ed99221aa",
  "0030_default_periods": "d71078208e580150ed0089d5294f9e3b901bd58de0cc88bc45581f069dc0c4a6",
  "0031_withdrawal_outcomes": "4137f7d07418f77d49a6aa7bda33a64ce3506390030b32de9a18eb133030b3a9",
  "0032_side_chats": "d22be4722652b578e2133940e28d5620a56e768a34ea7efdbbf0551323185491",
  "0033_side_answers": "4447ee589cc34e7f7c93c976da6a1d0a8de91630afa8df344636c00f3186ccfd",
  "0034_thread_words": "0cfe056cdf6c93f95b79cc8550a68c9894afd3ceed9cdaa14c6b465cb8bf792e",
  "0035_words_sources": "78c67de7b3050300242eded2cd27bdcc7710c74d0e07606c9e678308f1dca793",
  "0036_own_stages": "dd49fa1f5b9cc2fd236c2c8bb3dc914d4793395efe43823816002580a757515c",
  "0037_open_turns": "4f443885f5b8da79bfdad2498946a607609ad56b3db89aeb4ea3c00ae607d503",
  "0038_message_progress": "287e2748825f393fb52fc6e2b68b733fe449f77933627b95d61eb2a205652aaf",
};

const FIX =
  "Add a new migration instead of editing a shipped one; only a new id may be appended to FROZEN in packages/server/src/persistence/migrations-frozen.test.ts.";

/** Rows a later migration reads, so its data path runs too: the settings 0010 and 0019 move. */
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const app = { experimental: { voiceInput: true, embedding: false }, layout: { grid: { a: 1 } } };
  yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${JSON.stringify(app)})`;
  const supplied = { experimental: { voiceInput: false } };
  yield* sql`INSERT INTO settings (key, value) VALUES ('supplied', ${JSON.stringify(supplied)})`;
});

const runRecorded = (migration: Effect.Effect<unknown, unknown, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const ran: Array<string> = [];
    const record: SqlStatement.Transformer = (statement) => {
      const [text, params] = statement.compile();
      const shape = text.replace(/\s+/g, " ").trim();
      ran.push(params.length === 0 ? shape : `${shape} -- ${JSON.stringify(params)}`);
      return Effect.succeed(statement);
    };
    yield* migration.pipe(Effect.provideService(SqlStatement.CurrentTransformer, record));
    return createHash("sha256").update(ran.join("\n")).digest("hex");
  });

describe("shipped migrations", () => {
  it.effect("each runs what it ran when it shipped", () =>
    Effect.gen(function* () {
      const registry = Object.entries(migrations).toSorted(([a], [b]) => a.localeCompare(b));
      const hashes: Record<string, string> = {};
      for (const [id, migration] of registry) {
        hashes[id] = yield* runRecorded(migration);
        if (id === "0001_baseline") yield* seed;
      }

      const problems: Array<string> = [];
      for (const [id] of registry) {
        const frozen = FROZEN[id];
        if (frozen === undefined)
          problems.push(`${id} is new: add "${id}": "${hashes[id]}" to FROZEN.`);
        else if (frozen !== hashes[id])
          problems.push(`${id} no longer runs what it shipped with (now ${hashes[id]}). ${FIX}`);
      }
      for (const id of Object.keys(FROZEN))
        if (!(id in migrations))
          problems.push(`${id} was shipped and is gone from the registry. ${FIX}`);
      expect(problems).toEqual([]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
  );
});
