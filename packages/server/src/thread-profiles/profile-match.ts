import type { ThreadProfileBinding } from "@gram/contracts";
import { profileBindingOf, type ThreadProfile } from "@gram/contracts/server";
import { sameValue } from "./same-value.ts";

/**
 * What a server from before some of `profile`'s fields would have kept of it, where `kept` lacks
 * them. A platform that starts a thread on such a server leaves out what the server refuses, and
 * gives the whole profile again once the server is updated: it is the same profile, and the thread
 * would otherwise never reach another machine. Only fields that hold a thread to more, or say how
 * it answers, are looked past. What it may do (`charter`, `autonomy`, `server`, `commands`) never is.
 */
export const asKeptBefore = (
  kept: ThreadProfileBinding,
  profile: ThreadProfile,
): ThreadProfileBinding => {
  const { replies, unattended, sharedFolder, ...rest } = profile;
  const { fallbacks } = profile.model;
  const keptOneAgent = !(kept.fallbacks ?? []).some((each) => each.agent !== undefined);
  return profileBindingOf({
    ...rest,
    ...(replies === undefined || kept.replies === undefined ? {} : { replies }),
    ...(unattended === undefined || kept.unattended === undefined ? {} : { unattended }),
    ...(sharedFolder === undefined || kept.sharedFolder === undefined ? {} : { sharedFolder }),
    model:
      fallbacks === undefined || !keptOneAgent
        ? profile.model
        : { ...profile.model, fallbacks: fallbacks.filter((each) => each.agent === undefined) },
  });
};

/** Whether a thread that kept `kept` was started from `profile`, on this server or an older one. */
export const startedFrom = (
  kept: ThreadProfileBinding | undefined,
  profile: ThreadProfile,
): boolean => kept !== undefined && sameValue(asKeptBefore(kept, profile), kept);
