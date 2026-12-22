import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import {
  HostedCompanionEvent,
  HostedCompanionProblem,
  HostedCompanionSay,
  HostedCompanionTarget,
  HostedCompanionWhere,
} from "../hosted-companion.ts";
import { errors } from "./shared.ts";

/** The hosted server took no message, with why. The same `key` can be sent again. */
export class HostedCompanionUnsent extends Schema.TaggedError<HostedCompanionUnsent>()(
  "HostedCompanionUnsent",
  { message: Schema.String, problem: HostedCompanionProblem },
) {}

/**
 * The companion a hosted server keeps for the person, through the desktop app's sign-in there. Only
 * the machine's own user reaches these. `targets` is empty on a server the desktop app didn't
 * start. `watch` answers with the companion now, then again whenever it changed; a problem is an
 * event, never the feed's end.
 */
export const HostedCompanionRpcs = RpcGroup.make(
  Rpc.make("hostedCompanion.targets", {
    success: Schema.Array(HostedCompanionTarget),
    error: errors(),
  }),
  Rpc.make("hostedCompanion.watch", {
    payload: HostedCompanionWhere,
    success: HostedCompanionEvent,
    error: errors(),
    stream: true,
  }),
  Rpc.make("hostedCompanion.send", {
    payload: HostedCompanionSay,
    error: errors(HostedCompanionUnsent),
  }),
);
