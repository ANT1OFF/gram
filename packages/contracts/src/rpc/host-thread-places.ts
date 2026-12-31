import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { ThreadId } from "../ids.ts";
import { ProfileFile } from "../thread-profile.ts";

/**
 * What a control plane asks of a host for threads started from a profile, served by a host that
 * names `thread-places`: making a thread a folder of its own, laying a profile's files in a
 * checkout, and removing the folder. A folder made with `keep` may be there already, and keeps
 * what it holds. Part of `HostRpcs`, which gives the errors they fail with.
 */
export const hostThreadPlacesRpcs = <E extends Schema.Top>(readErrors: E) =>
  [
    Rpc.make("host.threadPlaces.make", {
      payload: {
        threadId: ThreadId,
        files: Schema.Array(ProfileFile),
        keep: Schema.optionalKey(Schema.Boolean),
      },
      success: Schema.Struct({ path: Schema.String }),
      error: readErrors,
    }),
    Rpc.make("host.threadPlaces.lay", {
      payload: { checkout: Schema.String, files: Schema.Array(ProfileFile) },
      success: Schema.Struct({ laid: Schema.Array(Schema.String) }),
      error: readErrors,
    }),
    Rpc.make("host.threadPlaces.remove", { payload: { threadId: ThreadId } }),
  ] as const;
