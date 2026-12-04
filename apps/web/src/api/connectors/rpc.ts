import * as Redacted from "effect/Redacted";

import { run, type RpcContext } from "../rpc-client";
import type { ConnectorsApi } from "./types";

/** `ConnectorsApi` over the RPC client. */
export const connectorsRpc = ({ client }: RpcContext): ConnectorsApi => ({
  listConnectors: (threadId) => run(client["connectors.list"]({ threadId })),
  reconnectConnector: (threadId, name) => run(client["connectors.reconnect"]({ threadId, name })),
  setConnectorEnabled: (threadId, name, enabled) =>
    run(client["connectors.setEnabled"]({ threadId, name, enabled })),
  authenticateConnector: (threadId, name) =>
    run(client["connectors.authenticate"]({ threadId, name })),
  addConnector: (input) => run(client["connectors.add"](input)),
  removeConnector: (input) => run(client["connectors.remove"](input)),
  listConfiguredConnectors: (input) => run(client["connectors.configured"](input)),
  signInConnector: (input) => run(client["connectors.signIn"](input)),
  listConnectorCatalogue: () => run(client["connectors.catalogue"](undefined)),
  getSharedConnectors: () => run(client["connectors.shared.state"](undefined)),
  setSharedConnectors: (servers, revision) =>
    run(client["connectors.shared.set"]({ servers, revision })),
  confirmSharedConnector: (server) => run(client["connectors.shared.confirm"]({ server })),
  setSharedValue: (server, name, value) =>
    run(client["connectors.shared.setValue"]({ server, name, value: Redacted.make(value) })),
  removeSharedValue: (server, name) =>
    run(client["connectors.shared.removeValue"]({ server, name })),
  signInSharedConnector: (server, given) =>
    run(
      client["connectors.shared.signIn"]({
        server,
        ...(given === undefined
          ? {}
          : {
              client: {
                id: given.id,
                issuer: given.issuer,
                ...(given.secret === undefined ? {} : { secret: Redacted.make(given.secret) }),
              },
            }),
      }),
    ),
  finishSharedSignIn: (attemptId) => run(client["connectors.shared.finishSignIn"]({ attemptId })),
  signOutSharedConnector: (server) => run(client["connectors.shared.signOut"]({ server })),
});
