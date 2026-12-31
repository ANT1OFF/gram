import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";
import { ReasoningVariant } from "./reasoning-variant.ts";

/** A model a profile names to fall back to, and the agent that runs it; absent, the profile's own. */
export const ProfileFallback = Schema.Struct({
  agent: Schema.optionalKey(AgentKind),
  model: Schema.NonEmptyString,
  effort: Schema.optionalKey(ReasoningVariant),
});
export type ProfileFallback = typeof ProfileFallback.Type;
