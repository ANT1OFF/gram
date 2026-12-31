import { createHmac, randomBytes } from "node:crypto";
import * as Effect from "effect/Effect";
import type { ServerRecordsShape } from "../persistence/server-records.ts";
import { machineAccountScope } from "../runtime/limit-wait.ts";

const keyedScope = (key: Buffer) => (machine: string, login: string) =>
  machineAccountScope(machine, createHmac("sha256", key).update(login).digest("hex"));

/** A runtime composed without persistent usage state still never exposes a global fingerprint. */
export const ephemeralAccountScope = () => keyedScope(randomBytes(32));

/** Only install-keyed pseudonyms leave the control plane for clients or persisted limit state. */
export const makeAccountScope = (records: Pick<ServerRecordsShape, "accountKey">) =>
  records
    .accountKey(randomBytes(32).toString("hex"))
    .pipe(
      Effect.flatMap((key) =>
        key !== undefined && /^[a-f0-9]{64}$/.test(key)
          ? Effect.succeed(keyedScope(Buffer.from(key, "hex")))
          : Effect.die(new Error("Account scope privacy state is invalid.")),
      ),
    );
