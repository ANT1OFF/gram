import {
  canonicalSharedList,
  MCP_CONFIG_LOADED_BY_THREADS,
  MCP_TARGET_LABEL,
  MCP_TARGET_SCOPES,
  type AgentConfiguredServers,
  type ConfiguredServer,
  type ConnectorSignIn,
  type McpTarget,
} from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, RefreshCw } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { openExternalUrl } from "@/api/open-external";
import { QueryError } from "@/components/not-available";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { oneOf } from "@/lib/one-of";
import { agoText } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { spin } from "@/motion";
import { ConnectorTools } from "@/panels/connector-details";
import {
  connectorMatrix,
  copyTo,
  FILTER_FROM,
  freshServersOf,
  MCP_TARGETS,
  SIGNED_OUT_OPEN_UP_TO,
  withSignIns,
  type ConnectorMatrixRow,
} from "@/panels/connectors-model";
import type { McpDraft } from "@/panels/mcp-config";

import { ConfirmStrip } from "./confirm-strip";
import { nextConfiguredRead } from "./connectors-refresh";
import { Cell, type SignIn } from "./connector-cell";
import { SettingsGroup, SETTINGS_STACK } from "./settings-group";
import { SharedServersSection, ShareStrip, useSharedServers } from "./shared-servers-section";
import { draftFromPaste, shareable } from "./shared-servers-model";
import { useFeature } from "./use-diagnostics";

const AddConnectorForm = lazy(() =>
  import("@/panels/connector-add-form").then((form) => ({ default: form.AddConnectorForm })),
);

const EVERY_PROJECT = "user-wide";

type Shelf = "table";

const SIGN_IN_WAIT_MS = 7 * 60_000;
const SIGN_IN_POLL_MS = 2_000;

const SIGN_IN_NOTE: Readonly<Record<AgentConfiguredServers["signIn"], string | undefined>> = {
  reported: undefined,
  onRequest: "Codex learns its sign-ins only by starting every server, so it checks when you ask.",
  liveOnly:
    "Claude Code's sign-ins show while a Claude thread is running, and it signs in through that thread.",
  never:
    "Antigravity signs in to a server itself, in agy, and doesn't say whether it has, so its sign-ins aren't shown.",
};

const NOT_LOADED_NOTE = (target: McpTarget) =>
  `${MCP_TARGET_LABEL[target]}'s own config is for ${target === "antigravity" ? "agy" : MCP_TARGET_LABEL[target]} outside Gram: Gram's ${MCP_TARGET_LABEL[target]} threads don't load it, and get the servers shared with every agent above.`;

const namesOf = (targets: ReadonlyArray<McpTarget>) => {
  const names = targets.map((target) => `${MCP_TARGET_LABEL[target]}'s`);
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

const AGENT_COLUMNS: (typeof MCP_TARGETS)["length"] = 3;
const COLUMNS = "@3xl/connectors:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))]";
const ROW_GRID = `flex flex-col gap-1.5 @3xl/connectors:grid ${COLUMNS} @3xl/connectors:items-start @3xl/connectors:gap-x-3 @3xl/connectors:gap-y-0`;

const LIVE_ONLY_THREADLESS_NOTE =
  "Claude Code's sign-ins show while a Claude thread is running. Sign in works without one.";

const signInNote = (agent: AgentConfiguredServers) =>
  agent.signIn === "liveOnly" && agent.threadlessSignIn === true
    ? LIVE_ONLY_THREADLESS_NOTE
    : SIGN_IN_NOTE[agent.signIn];

const claudeAiNote = (agent: AgentConfiguredServers, now: number): string | undefined => {
  if (agent.claudeAiFrom === "lastSeen") {
    const latest = agent.servers
      .flatMap((server) => (server.seenAt === undefined ? [] : [server.seenAt]))
      .toSorted()
      .at(-1);
    return `claude.ai connectors are as a Claude thread last reported them${
      latest === undefined ? "" : `, ${agoText(latest, now)}`
    }. A running one shows them live.`;
  }
  return agent.claudeAiFrom === "history"
    ? "claude.ai connectors you've used before are listed. A running Claude thread lists all of them, live."
    : undefined;
};

const signInKey = (target: McpTarget, name: string) => `${target}:${name}`;

interface Adding {
  readonly target?: McpTarget;
  readonly draft?: Partial<McpDraft>;
  readonly note?: string;
}

const shareableOf = (row: ConnectorMatrixRow) =>
  MCP_TARGETS.flatMap((target) => {
    const cell = row.cells[target];
    const server = cell === undefined ? undefined : shareable(cell);
    return server === undefined ? [] : [{ server, target }];
  })[0];

/**
 * Settings → Connectors: every agent's MCP servers side by side. A view, not a registry: each read
 * is fresh from the agents' own configs, each agent keeps its own servers and its own sign-ins, and
 * opening the page connects to nothing. Unused configured servers are folded away; signing in
 * always stays an explicit action in the chosen agent.
 */
export function ConnectorsSettings() {
  const api = useApi();
  const queryClient = useQueryClient();
  const connectorSignIn = useFeature("claudeAiConnectorSignIn", { settled: true });
  const [folder, setFolder] = useState(EVERY_PROJECT);
  const cwd = folder === EVERY_PROJECT ? undefined : folder;
  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
  });
  const [signIns, setSignIns] = useState<Readonly<Record<string, SignIn>>>({});
  const [notice, setNotice] = useState<string | undefined>();
  const [adding, setAdding] = useState<Adding | undefined>();
  const [removing, setRemoving] = useState<{
    target: McpTarget;
    server: ConfiguredServer;
    /** The project it was asked for, which a later project switch doesn't change. */
    cwd: string | undefined;
    /** The list it was asked from, which shows the confirmation under that row. */
    from: Shelf;
  }>();
  const [filter, setFilter] = useState("");
  const [signedOutOpen, setSignedOutOpen] = useState<boolean | undefined>();
  const signedOutId = useId();

  const signInsRef = useRef(signIns);
  useEffect(() => {
    signInsRef.current = signIns;
  }, [signIns]);
  const settleSignIns = (listed: ReadonlyArray<AgentConfiguredServers>) => {
    const over = listed.flatMap(({ target, servers }) =>
      servers.flatMap((server) =>
        (server.signedIn === true || server.signInFailed !== undefined) &&
        signInKey(target, server.name) in signInsRef.current
          ? [{ key: signInKey(target, server.name), target, server }]
          : [],
      ),
    );
    if (over.length === 0) return;
    setSignIns((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => !over.some((ended) => ended.key === key)),
      ),
    );
    const done = over.filter(({ server }) => server.signedIn === true);
    const failed = over.find(({ server }) => server.signedIn !== true);
    setNotice(
      failed === undefined
        ? `Signed in to ${[...new Set(done.map(({ server }) => server.name))].join(", ")}.`
        : `${MCP_TARGET_LABEL[failed.target]} didn't finish signing in to ${failed.server.name}: ${failed.server.signInFailed}`,
    );
  };

  const waitingOn = (target: McpTarget) =>
    Object.keys(signIns).some((key) => key.startsWith(`${target}:`));
  const freshNext = useRef(false);
  const read = async (checkSignIn?: ReadonlyArray<McpTarget>) => {
    const fresh =
      checkSignIn === undefined &&
      (freshNext.current || Object.keys(signInsRef.current).length > 0);
    freshNext.current = false;
    const listed = await api.listConfiguredConnectors({
      targets: MCP_TARGETS,
      ...(cwd === undefined ? {} : { cwd }),
      ...(checkSignIn === undefined ? {} : { checkSignIn }),
      ...(fresh ? { fresh } : {}),
    });
    settleSignIns(listed.agents);
    return listed;
  };
  const query = useQuery({
    queryKey: ["connectors-configured", cwd],
    queryFn: () => read(),
    retry: false,
    refetchInterval: (current) =>
      waitingOn("claude") ? SIGN_IN_POLL_MS : nextConfiguredRead(current.state.data),
  });
  const codexSignIns = useQuery({
    queryKey: ["connectors-codex-sign-ins", cwd],
    queryFn: () => read(["codex"]),
    enabled: false,
    retry: false,
  });
  const { refetch: checkCodex } = codexSignIns;
  const refresh = () => {
    freshNext.current = true;
    return queryClient.invalidateQueries({ queryKey: ["connectors-configured"] });
  };

  const agents = withSignIns(query.data?.agents ?? [], codexSignIns.data?.agents);
  const now = useNow(
    agents.some((agent) => agent.claudeAiFrom === "lastSeen"),
    undefined,
    30_000,
  );
  const agentOf = (target: McpTarget) => agents.find((agent) => agent.target === target);

  const waitingOnCodex = waitingOn("codex");
  useEffect(() => {
    if (!waitingOnCodex) return;
    const check = () => void checkCodex();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [waitingOnCodex, checkCodex]);

  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSettled: refresh,
  });

  const startSignIn = async (target: McpTarget, name: string, scope: string) => {
    const started = await api.signInConnector({
      target,
      name,
      scope,
      ...(cwd === undefined ? {} : { cwd }),
    });
    if (started.kind !== "onClaudeAi") {
      const key = signInKey(target, name);
      setSignIns((current) => ({
        ...current,
        [key]: started.kind === "open" ? { url: started.authorizationUrl } : {},
      }));
      setTimeout(
        () =>
          setSignIns((current) =>
            Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)),
          ),
        SIGN_IN_WAIT_MS,
      );
    }
    if (started.kind !== "started") await openExternalUrl(api, started.authorizationUrl);
    return started;
  };

  const signIn = (target: McpTarget, server: ConfiguredServer) =>
    action.mutate(async () => {
      const started: ConnectorSignIn = await startSignIn(target, server.name, server.scope);
      setNotice(
        started.kind === "onClaudeAi"
          ? `Finish signing in to ${server.name} on claude.ai. Claude threads take it up as they start, and it shows here once one reports it.`
          : `Finish signing in to ${server.name} in your browser. ${MCP_TARGET_LABEL[target]} keeps the sign-in; Gram never sees it.`,
      );
    });

  const remove = (target: McpTarget, server: ConfiguredServer, folderCwd: string | undefined) =>
    action.mutate(async () => {
      setRemoving(undefined);
      const scope = oneOf(MCP_TARGET_SCOPES[target], server.scope);
      if (scope === undefined) return;
      await api.removeConnector({
        ...(folderCwd === undefined ? {} : { cwd: folderCwd }),
        name: server.name,
        scope,
        target,
      });
      setNotice(`Removed ${server.name} from ${MCP_TARGET_LABEL[target]}.`);
    });

  const addTo = (row: ConnectorMatrixRow, target: McpTarget) =>
    action.mutate(async () => {
      setNotice(undefined);
      const label = MCP_TARGET_LABEL[target];
      const taken = await freshServersOf(
        (payload) => api.listConfiguredConnectors(payload),
        target,
        cwd,
      );
      const copy = copyTo(row, target, cwd !== undefined, taken);
      if (copy.kind === "present") {
        setNotice(`${label} already has it, as ${copy.name}.`);
        return;
      }
      const name = copy.kind === "form" ? copy.draft.name : row.name;
      if (taken.some((server) => server.name === name)) {
        throw new Error(
          `${label} already has a server called ${name}, which adding this one would replace. Remove that one first, or add this under another name with Add server….`,
        );
      }
      if (copy.kind === "form") {
        setAdding({ target, draft: copy.draft, note: copy.note });
        return;
      }
      await api.addConnector({
        ...(cwd === undefined ? {} : { cwd }),
        scope: copy.scope,
        name: row.name,
        config: copy.config,
        targets: [target],
      });
      setNotice(
        `Added ${row.name} to ${label}. It keeps its own sign-in, so sign in there too if you use it.`,
      );
    });

  const matrix = connectorMatrix(agents, filter);
  const showSignedOut =
    signedOutOpen ??
    (filter.trim() !== "" ||
      Object.keys(signIns).length > 0 ||
      matrix.signedOut.length <= SIGNED_OUT_OPEN_UP_TO);

  const cellFor = (target: McpTarget, row: ConnectorMatrixRow, from: Shelf = "table") => (
    <Cell
      key={target}
      target={target}
      row={row}
      busy={action.isPending}
      signInsUnknown={
        agentOf(target)?.signIn === "onRequest" || agentOf(target)?.threadlessSignIn === true
      }
      signIn={signIns[signInKey(target, row.cells[target]?.name ?? row.name)]}
      claudeAiFrom={agentOf(target)?.claudeAiFrom}
      connectorSignIn={connectorSignIn}
      now={now}
      onSignIn={(server) => signIn(target, server)}
      onOpenSignIn={(url) => void openExternalUrl(api, url)}
      onAdd={() => addTo(row, target)}
      onRemove={(server) => {
        setNotice(undefined);
        setRemoving({ target, server, cwd, from });
      }}
    />
  );

  const confirmFor = (row: ConnectorMatrixRow, from: Shelf) =>
    removing !== undefined &&
    removing.from === from &&
    row.cells[removing.target]?.name === removing.server.name &&
    row.cells[removing.target]?.scope === removing.server.scope && (
      <div role="cell" className="col-span-full pt-2">
        <ConfirmStrip
          label={`Remove ${removing.server.name} from ${MCP_TARGET_LABEL[removing.target]}`}
          message={`Remove ${removing.server.name} from ${MCP_TARGET_LABEL[removing.target]}? It comes out of that agent's config, and the other agents keep theirs. A sign-in it had isn't revoked.`}
          confirm="Remove server"
          busy={action.isPending}
          onConfirm={() => remove(removing.target, removing.server, removing.cwd)}
          onKeep={() => setRemoving(undefined)}
        />
      </div>
    );

  const shared = useSharedServers();
  const [sharing, setSharing] = useState<string | undefined>();
  const shareFor = (row: ConnectorMatrixRow) => {
    const share = shareableOf(row);
    if (
      share === undefined ||
      !shared.available ||
      shared.servers.some((each) => each.name.toLowerCase() === row.name.toLowerCase())
    )
      return undefined;
    const cell = row.cells[share.target]!;
    const shown = cell.url ?? [cell.command, ...(cell.args ?? [])].join(" ");
    return { ...share, asShown: shown === row.address };
  };
  const rows = (label: string, listed: ReadonlyArray<ConnectorMatrixRow>) => (
    <div role="rowgroup" aria-label={label}>
      {listed.map((row) => {
        const share = shareFor(row);
        return (
          <div
            key={row.name}
            role="row"
            aria-label={row.name}
            data-testid="configured-connector"
            className={cn(ROW_GRID, "border-t border-border px-3 py-2 text-meta")}
          >
            <div role="rowheader" className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate font-mono">{row.name}</span>
              {row.address !== undefined && (
                <span className="truncate text-muted-foreground" title={row.address}>
                  {row.address}
                </span>
              )}
              {share !== undefined && (
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto self-start p-0 text-left whitespace-normal text-muted-foreground hover:text-foreground"
                  aria-expanded={sharing === row.name}
                  onClick={() => setSharing(sharing === row.name ? undefined : row.name)}
                >
                  {share.asShown
                    ? "Use for every agent…"
                    : `Use ${MCP_TARGET_LABEL[share.target]}'s for every agent…`}
                </Button>
              )}
              {row.cells.claude?.tools !== undefined && (
                <ConnectorTools name={row.name} tools={row.cells.claude.tools} />
              )}
            </div>
            {MCP_TARGETS.map((target) => cellFor(target, row))}
            {confirmFor(row, "table")}
            {sharing === row.name && share !== undefined && (
              <div role="cell" className="col-span-full pt-2">
                <ShareStrip
                  key={`${share.target}:${canonicalSharedList([share.server])}`}
                  server={share.server}
                  from={MCP_TARGET_LABEL[share.target]}
                  onDone={() => setSharing(undefined)}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className={SETTINGS_STACK}>
      <SharedServersSection
        agents={agents}
        onAddToAgent={(text) => {
          setNotice(undefined);
          setAdding({ draft: draftFromPaste(text) });
        }}
      />
      <SettingsGroup
        label="In each agent's own config"
        description={`Read fresh from ${namesOf(MCP_TARGETS)} own configs. Gram stores none of them.`}
        card={false}
      >
        <div data-testid="connectors-settings" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={folder}
              items={[
                { value: EVERY_PROJECT, label: "Every project" },
                ...projects.map((project) => ({ value: project.root, label: project.name })),
              ]}
              onValueChange={(value) => {
                setFolder(value ?? EVERY_PROJECT);
                setRemoving(undefined);
                setAdding(undefined);
              }}
            >
              <SelectTrigger aria-label="Show servers for" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERY_PROJECT}>Every project</SelectItem>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.root}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-meta text-muted-foreground">
              {cwd === undefined
                ? "Servers you have in every project. Pick a project to see its own as well."
                : "With this project's own servers."}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              aria-expanded={adding !== undefined}
              onClick={() => {
                setAdding((open) => (open === undefined ? {} : undefined));
                setNotice(undefined);
              }}
            >
              Add server…
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh connectors"
              disabled={query.isFetching}
              onClick={() => void refresh()}
            >
              <RefreshCw aria-hidden ref={query.isFetching ? spin : undefined} />
            </Button>
          </div>

          {adding !== undefined && (
            <div className="overflow-hidden rounded-lg border border-border">
              {adding.note !== undefined && (
                <p className="border-b border-border px-3 py-2 text-meta text-muted-foreground">
                  {adding.note}
                </p>
              )}
              <Suspense fallback={null}>
                <AddConnectorForm
                  key={`${adding.target ?? "new"}:${adding.draft?.name ?? ""}`}
                  cwd={cwd}
                  agent={adding.target}
                  initial={adding.draft}
                  onCancel={() => setAdding(undefined)}
                  onAdded={(message) => {
                    setAdding(undefined);
                    setNotice(message);
                    void refresh();
                  }}
                />
              </Suspense>
            </div>
          )}
          {notice && (
            <p role="status" className="text-meta text-muted-foreground">
              {notice}
            </p>
          )}
          {action.error && (
            <p role="alert" className="text-meta text-destructive">
              {errorMessage(action.error)}
            </p>
          )}
          {matrix.total > FILTER_FROM && (
            <input
              type="search"
              aria-label="Filter connectors"
              placeholder="Filter by name"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-meta outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          )}

          {query.isPending ? (
            <p className="text-reading text-muted-foreground">Reading each agent&rsquo;s config…</p>
          ) : query.isError ? (
            <QueryError error={query.error} feature="Connectors" />
          ) : (
            <div
              role="table"
              aria-label="MCP servers by agent"
              className="@container/connectors overflow-hidden rounded-lg border border-border"
              aria-colcount={AGENT_COLUMNS + 1}
            >
              <div role="rowgroup">
                <div
                  role="row"
                  className={cn(
                    "flex flex-wrap items-center gap-x-4 gap-y-1 bg-muted/30 px-3 py-1.5 text-meta text-muted-foreground @3xl/connectors:grid @3xl/connectors:gap-x-3",
                    COLUMNS,
                  )}
                >
                  <span role="columnheader" className="hidden @3xl/connectors:block">
                    Server
                  </span>
                  {MCP_TARGETS.map((target) => {
                    const agent = agentOf(target);
                    return (
                      <span
                        key={target}
                        role="columnheader"
                        className="flex min-w-0 flex-wrap items-center gap-x-1.5"
                        title={
                          agent === undefined
                            ? undefined
                            : [
                                MCP_CONFIG_LOADED_BY_THREADS[target]
                                  ? undefined
                                  : NOT_LOADED_NOTE(target),
                                signInNote(agent),
                              ]
                                .filter((note) => note !== undefined)
                                .join(" ")
                        }
                      >
                        {MCP_TARGET_LABEL[target]}
                        {!MCP_CONFIG_LOADED_BY_THREADS[target] && (
                          <span className="opacity-70">· outside Gram</span>
                        )}
                        {agent?.signIn === "onRequest" && agent.servers.length > 0 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-5 px-1 text-meta"
                            pending={codexSignIns.isFetching}
                            pendingLabel="Checking…"
                            title={SIGN_IN_NOTE.onRequest}
                            onClick={() => void checkCodex()}
                          >
                            Check sign-ins
                          </Button>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
              {agents.flatMap((agent) =>
                agent.error === undefined
                  ? []
                  : [
                      <p
                        key={agent.target}
                        className="border-t border-border px-3 py-2 text-meta text-muted-foreground"
                      >
                        Couldn&rsquo;t read {MCP_TARGET_LABEL[agent.target]}&rsquo;s config:{" "}
                        {agent.error}
                      </p>,
                    ],
              )}
              {matrix.total === 0 ? (
                <p className="border-t border-border px-3 py-3 text-meta text-muted-foreground">
                  No agent has an MCP server yet. “Add server…” sets one up.
                </p>
              ) : matrix.inUse.length + matrix.signedOut.length === 0 ? (
                <p className="border-t border-border px-3 py-3 text-meta text-muted-foreground">
                  No server matches “{filter.trim()}”.
                </p>
              ) : (
                <>
                  {rows("Servers", matrix.inUse)}
                  {matrix.signedOut.length > 0 && (
                    <>
                      <button
                        type="button"
                        aria-expanded={showSignedOut}
                        aria-controls={signedOutId}
                        onClick={() => setSignedOutOpen(!showSignedOut)}
                        className="flex w-full items-center gap-1.5 border-t border-border px-3 py-1.5 text-left text-meta text-muted-foreground outline-none hover:bg-accent/40 focus-visible:bg-accent/40"
                      >
                        <ChevronRight
                          aria-hidden
                          className={cn(
                            "size-icon-chip shrink-0 motion-safe:transition-transform",
                            showSignedOut && "rotate-90",
                          )}
                        />
                        <span>Not signed in</span>
                        <span className="tabular-nums">· {matrix.signedOut.length}</span>
                        <span className="ml-auto truncate opacity-70">
                          Sign in to the ones you need
                        </span>
                      </button>
                      <div id={signedOutId} hidden={!showSignedOut}>
                        {rows("Servers not signed in", matrix.signedOut)}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
          <ul className="flex flex-col gap-1 text-meta text-muted-foreground">
            {agents.flatMap((agent) =>
              [
                MCP_CONFIG_LOADED_BY_THREADS[agent.target]
                  ? undefined
                  : NOT_LOADED_NOTE(agent.target),
                signInNote(agent),
                claudeAiNote(agent, now),
                agent.claudeAiUnavailable,
              ].flatMap((note, i) =>
                note === undefined ? [] : [<li key={`${agent.target}-${i}`}>{note}</li>],
              ),
            )}
          </ul>
        </div>
      </SettingsGroup>
    </div>
  );
}
