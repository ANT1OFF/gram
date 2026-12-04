import type {
  AddConnectorPayload,
  ConfiguredConnectors,
  ConfiguredConnectorsPayload,
  ConnectorCatalogue,
  ConnectorConfigResult,
  ConnectorList,
  ConnectorSignIn,
  ConnectorSignInPayload,
  ConnectorToggleResult,
  RemoveConnectorPayload,
  SharedMcpServer,
  SharedMcpServerState,
  SharedSignInStarted,
  ThreadId,
} from "@gram/contracts";

/** An OAuth app the person registered for Gram at `issuer`, which `needsClient` named. */
export interface SharedSignInClient {
  readonly id: string;
  readonly secret?: string;
  readonly issuer: string;
}

/** `connectors.*`: a thread's live MCP connectors, and each agent's configured servers. */
export interface ConnectorsApi {
  /** The thread's MCP connectors; `live: false` when there's no session to ask. Never starts one. */
  listConnectors(threadId: ThreadId): Promise<ConnectorList>;
  /** Rejects with `InvalidState` while the thread has no live session. */
  reconnectConnector(threadId: ThreadId, name: string): Promise<void>;
  /** Applied live, or by reopening the session once it's idle when the agent can't toggle live. */
  setConnectorEnabled(
    threadId: ThreadId,
    name: string,
    enabled: boolean,
  ): Promise<ConnectorToggleResult>;
  /**
   * Starts the agent's own OAuth sign-in for a connector. `open` carries the page for the app to
   * open; with `started` the agent opened it. The list shows the outcome once the agent has it.
   */
  authenticateConnector(threadId: ThreadId, name: string): Promise<ConnectorSignIn>;
  /** Adds an MCP server through Claude Code's CLI; a live session reopens once idle to connect it. */
  addConnector(input: AddConnectorPayload): Promise<ConnectorConfigResult>;
  /** Removes an MCP server; without `scope`, from whichever scope has it. */
  removeConnector(input: RemoveConnectorPayload): Promise<ConnectorConfigResult>;
  /**
   * Every agent's configured MCP servers, read fresh from the agents' own configs with no thread and
   * no connection made. Header and env values never come; `checkSignIn` is only for a user who asked.
   */
  listConfiguredConnectors(input: ConfiguredConnectorsPayload): Promise<ConfiguredConnectors>;
  /** `authenticateConnector` from Settings; Claude Code needs a Claude thread running for it. */
  signInConnector(input: ConnectorSignInPayload): Promise<ConnectorSignIn>;
  /** EXAMPLE's MCP platform's servers, read from GitHub when asked; no server is contacted. */
  listConnectorCatalogue(): Promise<ConnectorCatalogue>;
  /** The MCP servers Gram gives every agent, each with whether the person confirmed it. */
  getSharedConnectors(): Promise<SharedMcpServerState>;
  /**
   * Replaces the MCP servers Gram gives every agent with `servers`, made from the list at
   * `revision`, checked whole: a refused entry, or a list that changed since, changes nothing. It
   * confirms a server it adds or changes, never one the person hadn't confirmed.
   */
  setSharedConnectors(
    servers: ReadonlyArray<SharedMcpServer>,
    revision: string,
  ): Promise<SharedMcpServerState>;
  /** Confirms `server` exactly as the person was shown it, so agents get it while it is stored so. */
  confirmSharedConnector(server: SharedMcpServer): Promise<SharedMcpServerState>;
  /**
   * Keeps `value` for the value `name` that `server`, as the person was shown it, takes. It goes
   * once to Gram's key store and is never sent back.
   */
  setSharedValue(
    server: SharedMcpServer,
    name: string,
    value: string,
  ): Promise<SharedMcpServerState>;
  /** Forgets the value for `name` that `server` takes. */
  removeSharedValue(server: SharedMcpServer, name: string): Promise<SharedMcpServerState>;
  /**
   * Starts Gram's own sign-in to `server`: its page and the host it signs in at, or that the person
   * registers an OAuth app for Gram first and signs in again with `client`.
   */
  signInSharedConnector(
    server: SharedMcpServer,
    client?: SharedSignInClient,
  ): Promise<SharedSignInStarted>;
  /** Waits, up to ten minutes, for the person to come back from the sign-in page. */
  finishSharedSignIn(attemptId: string): Promise<SharedMcpServerState>;
  /** Signs Gram out of `server`, revoking its access where the server allows it. */
  signOutSharedConnector(server: SharedMcpServer): Promise<SharedMcpServerState>;
}
