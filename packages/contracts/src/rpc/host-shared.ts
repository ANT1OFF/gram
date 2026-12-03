import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { WorkspaceId } from "../ids.ts";
import {
  SHARED_PART_BYTES,
  SHARED_STAND_INS_AT_ONCE,
  SharedListing,
  SharedPart,
  SharedStandInPlace,
} from "../shared-folder.ts";
import { PositiveInt } from "./shared.ts";

/**
 * What a control plane asks of a host that keeps workspaces' shared folders (`shared-folders`):
 * open, list, read, write and remove in its copy, and on a host that keeps lazy copies
 * (`shared-lazy`), place stand-ins. Part of `HostRpcs`, which gives the errors each fails with.
 */
export const hostSharedRpcs = <E extends Schema.Top>(readErrors: E) =>
  [
    Rpc.make("host.shared.open", {
      payload: { workspaceId: WorkspaceId },
      success: Schema.Struct({ path: Schema.String }),
      error: readErrors,
    }),
    Rpc.make("host.shared.list", {
      payload: { workspaceId: WorkspaceId },
      success: SharedListing,
      error: readErrors,
    }),
    Rpc.make("host.shared.read", {
      payload: {
        workspaceId: WorkspaceId,
        path: Schema.String,
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        length: PositiveInt.check(Schema.isLessThanOrEqualTo(SHARED_PART_BYTES)),
      },
      success: SharedPart,
      error: readErrors,
    }),
    Rpc.make("host.shared.write", {
      payload: {
        workspaceId: WorkspaceId,
        path: Schema.String,
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        data: Schema.String,
        size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        mtimeMs: Schema.Number,
        sha256: Schema.String,
        ifMatch: Schema.String,
      },
      success: Schema.Struct({ placed: Schema.Boolean }),
      error: readErrors,
    }),
    Rpc.make("host.shared.remove", {
      payload: { workspaceId: WorkspaceId, path: Schema.String, ifMatch: Schema.String },
      success: Schema.Struct({ removed: Schema.Boolean }),
      error: readErrors,
    }),
    Rpc.make("host.shared.standIns", {
      payload: {
        workspaceId: WorkspaceId,
        standIns: Schema.Array(SharedStandInPlace).check(
          Schema.isMaxLength(SHARED_STAND_INS_AT_ONCE),
        ),
      },
      success: Schema.Struct({ placed: Schema.Array(Schema.Boolean) }),
      error: readErrors,
    }),
  ] as const;
