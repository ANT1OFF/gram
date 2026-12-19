import { GramRpcs } from "@gram/contracts";
import * as Layer from "effect/Layer";
import {
  type HttpRouter,
  type Rpc,
  type RpcGroup,
  RpcSerialization,
  RpcServer,
} from "../platform/unstable.ts";
import { ActorGuard } from "../rpc/actor-guard.ts";
import { CompanionGuard } from "../rpc/companion-guard.ts";
import { RpcHandlersLayer } from "../rpc/handlers/index.ts";
import { COMPANION_SOCKET_PATH } from "./auth.ts";

/**
 * Serves `group` as JSON over the `/ws` WebSocket. A handler's defect fails only its own request:
 * by default the RPC server sends it to the whole connection, and the client then fails every call
 * and stream on the socket, so one bad request reconnects every open thread.
 */
export const rpcRoutes = <Rpcs extends Rpc.Any, E, R>(
  group: RpcGroup.RpcGroup<Rpcs>,
  handlers: Layer.Layer<Rpc.ToHandler<Rpcs>, E, R>,
  path: HttpRouter.PathInput = "/ws",
) =>
  RpcServer.layer(group, { disableTracing: true, disableFatalDefects: true }).pipe(
    Layer.provide(handlers),
    Layer.provide(RpcServer.layerProtocolWebsocket({ path })),
    Layer.provide(RpcSerialization.layerJson),
  );

export const RpcRoutes = rpcRoutes(GramRpcs.middleware(ActorGuard), RpcHandlersLayer).pipe(
  Layer.provide(ActorGuard.layer),
);

/**
 * The same RPCs on the companion's own socket, where `CompanionGuard` refuses every one the
 * companion doesn't need, before `ActorGuard` sees it. The socket, not a header, says a call is the companion's: a caller can
 * name any header on its own messages, but only the companion's sign-in reaches this path.
 */
export const CompanionRpcRoutes = rpcRoutes(
  GramRpcs.middleware(CompanionGuard),
  RpcHandlersLayer,
  COMPANION_SOCKET_PATH,
).pipe(Layer.provide(CompanionGuard.layer), Layer.provide(ActorGuard.layer));
