import { deviceTimeout } from "@gram/contracts";
import * as Schema from "effect/Schema";
import type { DeviceTurn } from "./turns.ts";

/** What `device_run` takes. */
export const RunInput = Schema.Struct({
  folder: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  command: Schema.String,
  reason: Schema.String,
  timeoutSeconds: Schema.optionalKey(Schema.Int),
});
export type RunInput = typeof RunInput.Type;

/**
 * How long a command may run: what was asked, and never past the ten minutes of the turn's
 * grant where the device holds requests to it.
 */
export const commandTimeout = (
  { anyThread, grant, waitedMs }: DeviceTurn,
  seconds: number | undefined,
) =>
  Math.min(
    deviceTimeout(seconds === undefined ? undefined : seconds * 1000),
    grant === undefined || anyThread === true
      ? Infinity
      : Math.max(1_000, grant.grant.expiresAt + (waitedMs ?? 0) - Date.now()),
  );
