import {
  sharedListRevision,
  type AgentConfiguredServers,
  type SharedMcpServer,
  type SharedMcpServerEntry,
  type SharedMcpServerState,
} from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Globe, SquareTerminal, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { agentLabel } from "@/agents/agent-display";
import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";

import { ConfirmStrip } from "./confirm-strip";
import { RowMenuButton, type RowAction } from "./row-menu";
import { SettingsGroup } from "./settings-group";
import {
  agentsText,
  readPaste,
  rowNotes,
  SHARED_AGENTS,
  whereText,
  withAgent,
} from "./shared-servers-model";

const SHARED_KEY = ["connectors-shared"] as const;

const FILTER_FROM_SERVERS = 8;

/**
 * The MCP servers Gram gives every agent, from `connectors.shared.state`, each with whether the
 * person confirmed it; a save, and a confirmation of one server, made from the revision this
 * window read, which the server refuses if the list moved on since.
 */
export function useSharedServers() {
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: SHARED_KEY, queryFn: () => api.getSharedConnectors() });
  const entries = query.data?.entries ?? [];
  const servers = entries.map((entry) => entry.server);
  const revision = query.data?.revision ?? sharedListRevision([]);
  const save = useMutation({
    mutationFn: (next: ReadonlyArray<SharedMcpServer>) => api.setSharedConnectors(next, revision),
    onSuccess: (state: SharedMcpServerState) => queryClient.setQueryData(SHARED_KEY, state),
    onError: () => void queryClient.invalidateQueries({ queryKey: SHARED_KEY }),
  });
  const confirm = useMutation({
    mutationFn: (server: SharedMcpServer) => api.confirmSharedConnector(server),
    onSuccess: (state: SharedMcpServerState) => queryClient.setQueryData(SHARED_KEY, state),
    onError: () => void queryClient.invalidateQueries({ queryKey: SHARED_KEY }),
  });
  return { entries, servers, save, confirm };
}

/**
 * Settings → Connectors' first group: the servers Gram gives every agent it runs on this computer.
 * A paste says under the field what it adds, its whole command included, and Enter adds it for
 * every agent; each row's one control says which agents get it.
 */
export function SharedServersSection({
  agents,
  onAddToAgent,
}: {
  /** What each agent's own config holds, to say where an agent keeps its own server of a name. */
  agents: ReadonlyArray<AgentConfiguredServers>;
  /** Opens the per-agent form with `text`, for a server the list can't hold (one with a key). */
  onAddToAgent: (text: string) => void;
}) {
  const { entries, servers, save, confirm } = useSharedServers();
  const [text, setText] = useState("");
  const [name, setName] = useState<string | undefined>();
  const [removing, setRemoving] = useState<string | undefined>();
  const [filter, setFilter] = useState("");
  const errorId = useId();
  const pasted = readPaste(text, servers, name?.trim() === "" ? undefined : name);
  const refused = pasted !== undefined && "error" in pasted;
  const shown = entries.filter((entry) =>
    entry.server.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (pasted === undefined || "error" in pasted) return;
    save.mutate([...servers, pasted.server], {
      onSuccess: () => {
        setText("");
        setName(undefined);
      },
    });
  };
  const removeAction = (serverName: string): ReadonlyArray<RowAction> => [
    {
      label: "Remove…",
      icon: Trash2,
      danger: true,
      disabled: save.isPending,
      onSelect: () => setRemoving(serverName),
    },
  ];
  const replace = (next: SharedMcpServer) =>
    save.mutate(servers.map((each) => (each.name === next.name ? next : each)));

  return (
    <SettingsGroup
      label="For every agent"
      description="Gram gives these to every agent it runs on this computer."
      keywords={["mcp", "servers", "shared", "every agent", "antigravity", "grok", "opencode"]}
      card={false}
    >
      <div className="flex flex-col gap-2" data-testid="shared-servers">
        <form className="flex items-center gap-2" onSubmit={add}>
          <Input
            aria-label="Server URL or command"
            placeholder="Paste a server URL or command, then Enter"
            className="max-w-none font-mono text-meta"
            value={text}
            invalid={refused}
            {...(refused ? { "aria-describedby": errorId } : {})}
            onChange={(event) => {
              setText(event.target.value);
              setName(undefined);
              save.reset();
            }}
          />
          {pasted !== undefined && !refused && (
            <Button type="submit" size="sm" pending={save.isPending} pendingLabel="Adding…">
              Add
            </Button>
          )}
        </form>
        {pasted !== undefined &&
          ("error" in pasted ? (
            <p
              id={errorId}
              role="alert"
              className="flex flex-wrap items-center gap-x-2 text-meta text-destructive"
            >
              <span>{pasted.error}</span>
              <Button
                type="button"
                size="sm"
                variant="link"
                className="h-auto p-0"
                onClick={() => onAddToAgent(text)}
              >
                Add to an agent&rsquo;s config…
              </Button>
            </p>
          ) : (
            <Preview
              server={pasted.server}
              host={pasted.host}
              renaming={name !== undefined}
              name={name ?? pasted.server.name}
              onRename={setName}
            />
          ))}
        {(save.error ?? confirm.error) && (
          <p role="alert" className="text-meta text-destructive">
            {errorMessage(save.error ?? confirm.error)}
          </p>
        )}
        {servers.length > FILTER_FROM_SERVERS && (
          <Input
            type="search"
            aria-label="Filter servers for every agent"
            placeholder="Filter by name"
            className="max-w-xs text-meta"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {servers.length === 0 ? (
          <p className="px-1 text-meta text-muted-foreground">No shared servers yet</p>
        ) : (
          <ul
            aria-label="Servers for every agent"
            className="flex flex-col rounded-lg border border-edge-group bg-card [&>li]:border-border/60 [&>li~li]:border-t"
          >
            {shown.map((entry) => {
              const server = entry.server;
              return (
                <li
                  key={server.name}
                  data-testid="shared-server"
                  data-status={entry.status}
                  aria-label={server.name}
                  className="flex flex-col gap-2 px-3 py-2"
                >
                  {entry.status === "confirmed" ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-1 basis-60 flex-col">
                        <span
                          className={
                            server.off === true
                              ? "font-mono text-meta text-muted-foreground"
                              : "font-mono text-meta"
                          }
                        >
                          {server.name}
                        </span>
                        <span
                          className="truncate text-meta text-muted-foreground"
                          title={whereText(server)}
                        >
                          {[whereText(server), ...rowNotes(server, agents, entry.leftOutIn)].join(
                            " · ",
                          )}
                        </span>
                      </div>
                      <AgentsMenu server={server} busy={save.isPending} onChange={replace} />
                      <RowMenuButton
                        label={`${server.name} actions`}
                        actions={removeAction(server.name)}
                      />
                    </div>
                  ) : (
                    <Unconfirmed
                      entry={entry}
                      busy={confirm.isPending || save.isPending}
                      onConfirm={() => confirm.mutate(server)}
                      actions={removeAction(server.name)}
                    />
                  )}
                  {removing === server.name && (
                    <ConfirmStrip
                      label={`Remove ${server.name}`}
                      message={`Remove ${server.name}? No agent gets it from its next session. Each agent's own servers stay.`}
                      confirm="Remove server"
                      busy={save.isPending}
                      onConfirm={() =>
                        save.mutate(
                          servers.filter((each) => each.name !== server.name),
                          { onSuccess: () => setRemoving(undefined) },
                        )
                      }
                      onKeep={() => setRemoving(undefined)}
                    />
                  )}
                </li>
              );
            })}
            {shown.length === 0 && (
              <li className="px-3 py-2 text-meta text-muted-foreground">No matches</li>
            )}
          </ul>
        )}
      </div>
    </SettingsGroup>
  );
}

function Preview({
  server,
  host,
  renaming,
  name,
  onRename,
}: {
  server: SharedMcpServer;
  host: string | undefined;
  renaming: boolean;
  name: string;
  onRename: (name: string) => void;
}) {
  const remote = server.server.type === "http";
  const Icon = remote ? Globe : SquareTerminal;
  return (
    <div
      className="flex items-start gap-2 text-meta text-muted-foreground"
      data-testid="shared-preview"
    >
      <Icon aria-hidden className="mt-0.5 size-icon-row shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p>
          {remote ? (
            <>
              A remote server at <span className="font-medium text-foreground">{host}</span>
            </>
          ) : (
            "A program each agent's session runs on this computer"
          )}
          , as{" "}
          {renaming ? (
            <input
              aria-label="Name"
              className="h-6 w-40 rounded-md border border-input bg-transparent px-1.5 font-mono text-meta text-foreground outline-none focus-visible:border-ring"
              value={name}
              autoFocus
              onChange={(event) => onRename(event.target.value)}
            />
          ) : (
            <span className="font-mono text-foreground">{server.name}</span>
          )}
          , for every agent.{" "}
          {!renaming && (
            <Button
              type="button"
              size="sm"
              variant="link"
              className="inline h-auto p-0 align-baseline"
              onClick={() => onRename(name)}
            >
              Rename
            </Button>
          )}
        </p>
        {!remote && (
          <p className="font-mono break-all text-foreground" aria-label="Runs">
            {whereText(server)}
          </p>
        )}
      </div>
    </div>
  );
}

function AgentsMenu({
  server,
  busy,
  onChange,
}: {
  server: SharedMcpServer;
  busy: boolean;
  onChange: (server: SharedMcpServer) => void;
}) {
  const on = (agent: (typeof SHARED_AGENTS)[number]) =>
    server.off !== true && !(server.offFor ?? []).includes(agent);
  const count = SHARED_AGENTS.filter(on).length;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`Agents for ${server.name}: ${agentsText(server)}`}
            className="text-muted-foreground"
          />
        }
      >
        {agentsText(server)}
        <ChevronDown aria-hidden />
      </MenuTrigger>
      <MenuContent>
        {SHARED_AGENTS.map((agent) => (
          <MenuCheckboxItem
            key={agent}
            checked={on(agent)}
            onCheckedChange={(checked) => onChange(withAgent(server, agent, checked))}
          >
            {agentLabel(agent)}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        {count < SHARED_AGENTS.length && (
          <MenuItem onClick={() => onChange(withAgent(server, "all", true))}>
            Give to every agent
          </MenuItem>
        )}
        {count > 0 && (
          <MenuItem onClick={() => onChange(withAgent(server, "all", false))}>
            Turn off for every agent
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}

function Unconfirmed({
  entry,
  busy,
  onConfirm,
  actions,
}: {
  entry: SharedMcpServerEntry;
  busy: boolean;
  onConfirm: () => void;
  actions: ReadonlyArray<RowAction>;
}) {
  const server = entry.server;
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5 text-meta">
        <span className="font-mono">{server.name}</span>
        <span className="text-status-needs">
          {entry.status === "new"
            ? "Added outside Gram. No agent gets it until you confirm it."
            : "Changed outside Gram. No agent gets it until you confirm the change."}
        </span>
        <span className="font-mono break-all text-foreground">
          {server.server.type === "http" ? "Reaches " : "Runs "}
          {whereText(server)}
        </span>
        {entry.confirmedAs !== undefined && (
          <span className="font-mono break-all text-muted-foreground">
            You confirmed: {whereText(entry.confirmedAs)}
          </span>
        )}
      </div>
      <Button
        size="sm"
        variant="outline"
        pending={busy}
        pendingLabel="Confirming…"
        onClick={onConfirm}
      >
        Confirm
      </Button>
      <RowMenuButton label={`${server.name} actions`} actions={actions} />
    </div>
  );
}
