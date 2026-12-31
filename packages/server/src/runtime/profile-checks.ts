import {
  type AgentKind,
  COMMANDS_NEEDED,
  commandsNeeded,
  InvalidState,
  profileAllowsModel,
  profileModelRefusal,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";

/** Refuses an agent that can't hold the thread to what its profile says (`ThreadProfile.commands`). */
export const checkProfileAgent = (thread: Pick<Thread, "profile">, agent: AgentKind) =>
  commandsNeeded(thread, agent)
    ? Effect.fail(new InvalidState({ message: COMMANDS_NEEDED }))
    : Effect.void;

/**
 * Refuses a model the thread's profile doesn't let its sessions run (`ProfileModel.choices`): by
 * the name asked for, or by what the listed row runs. Nothing where the profile sets no limit.
 */
export const checkProfileModel = (
  thread: Pick<Thread, "profile"> | undefined,
  model: string,
  row?: { readonly id: string; readonly resolvedId?: string | undefined },
) =>
  Effect.gen(function* () {
    const profile = thread?.profile;
    if (profile?.models === undefined) return;
    if (profileAllowsModel(profile, model)) return;
    if (row !== undefined && profileAllowsModel(profile, row.id, row.resolvedId)) return;
    if (row === undefined) return;
    return yield* new InvalidState({ message: profileModelRefusal(profile, model) });
  });
