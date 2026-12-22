import * as Schema from "effect/Schema";
import { ProfileId } from "../ids.ts";

/** What the host's agents keep across sessions, dropped so the next session reads it afresh. */
export const HostAgentReload = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("runtime") }),
  Schema.Struct({
    kind: Schema.Literal("config"),
    profileId: Schema.optionalKey(ProfileId),
  }),
  Schema.Struct({ kind: Schema.Literal("allConfig") }),
]);
export type HostAgentReload = typeof HostAgentReload.Type;
