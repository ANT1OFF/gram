import {
  canonicalSharedList,
  sharedListRevision,
  type AgentConfiguredServers,
  type SharedMcpServer,
  type SharedMcpServerEntry,
  type SharedMcpServerState,
} from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, CircleSlash, Globe, SquareTerminal, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { agentLabel } from "@/agents/agent-display";
import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { useServes } from "@/api/use-serves";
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
import { useNow } from "@/lib/use-now";

import { ConfirmStrip } from "./confirm-strip";
import { RowMenuButton, type RowAction } from "./row-menu";
import { agentNotGiven, keptCredentialFate } from "./shared-credentials-model";
import { forgetNotRevoked, keepSharedState, useNotRevoked } from "./shared-outcomes";
import { ConfirmedServerRow } from "./shared-server-row";
import { SettingsGroup } from "./settings-group";
import {
  agentsText,
  checkAddition,
  definitionLines,
  hasMarks,
  readPaste,
  SHARED_AGENTS,
  SHARED_KEY,
  spell,
  spelledKey,
  whereSpelled,
  whyNotConfirmable,
  withAgent,
  type DefinitionLine,
} from "./shared-servers-model";
import { SpelledText } from "./spelled-text";

const FILTER_FROM_SERVERS = 8;

const SETTLE_MS = 1_000;

const MARKED =
  "It has characters outside plain ASCII, marked here by code point: some look like others.";

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function useSettled(ms: number): boolean {
  const [since] = useState(() => Date.now());
  const [settled, setSettled] = useState(false);
  const now = useNow(!settled, undefined, ms / 4);
  if (!settled && now - since >= ms) setSettled(true);
  return settled;
}

/**
 * The MCP servers Gram gives every agent, from `connectors.shared.state`, each with whether the
 * person confirmed it; a save, and a confirmation of one server, made from the revision this
 * window read, which the server refuses if the list moved on since. `available` only once the list
 * was read: a paired browser, or a server older than this build, gets no controls.
 */
export function useSharedServers() {
  const api = useApi();
  const serves = useServes("connectors.shared.state");
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: SHARED_KEY,
    queryFn: () => api.getSharedConnectors(),
    enabled: serves,
    retry: false,
  });
  const entries = query.data?.entries ?? [];
  const servers = entries.map((entry) => entry.server);
  const revision = query.data?.revision ?? sharedListRevision([]);
  const save = useMutation({
    mutationFn: (next: ReadonlyArray<SharedMcpServer>) => api.setSharedConnectors(next, revision),
    onSuccess: (state: SharedMcpServerState) => keepSharedState(queryClient, state),
    onError: () => void queryClient.invalidateQueries({ queryKey: SHARED_KEY }),
  });
  const confirm = useMutation({
    mutationFn: (server: SharedMcpServer) => api.confirmSharedConnector(server),
    onSuccess: (state: SharedMcpServerState) => keepSharedState(queryClient, state),
    onError: () => void queryClient.invalidateQueries({ queryKey: SHARED_KEY }),
  });
  return {
    serves,
    query,
    available: serves && query.isSuccess,
    entries,
    servers,
    save,
    confirm,
  };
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
  const { serves, query, entries, servers, save, confirm } = useSharedServers();
  const [text, setText] = useState("");
  const [name, setName] = useState<string | undefined>();
  const [removing, setRemoving] = useState<{ index: number; name: string } | undefined>();
  const [filter, setFilter] = useState("");
  const queryClient = useQueryClient();
  const notRevoked = useNotRevoked().filter(
    (each) =>
      !entries.some(
        (entry) => entry.status === "confirmed" && sameName(entry.server.name, each.name),
      ),
  );
  const errorId = useId();
  const nameErrorId = useId();
  const read = readPaste(text, servers);
  const pasted =
    read === undefined || "error" in read || name === undefined
      ? read
      : name.trim() === ""
        ? { error: "Give it a name." }
        : readPaste(text, servers, name);
  const refused = read !== undefined && "error" in read;
  const misnamed = !refused && pasted !== undefined && "error" in pasted ? pasted.error : undefined;
  const twins = (serverName: string) =>
    servers.filter((each) => sameName(each.name, serverName)).length > 1;
  const shown = entries.flatMap((entry, index) =>
    entry.server.name.toLowerCase().includes(filter.trim().toLowerCase()) ? [{ entry, index }] : [],
  );

  if (!serves) return null;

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
  const removeAction = (index: number, serverName: string): ReadonlyArray<RowAction> => [
    {
      label: "Remove…",
      icon: Trash2,
      danger: true,
      disabled: save.isPending,
      onSelect: () => setRemoving({ index, name: serverName }),
    },
  ];
  const replace = (index: number, next: SharedMcpServer) =>
    save.mutate(servers.map((each, i) => (i === index ? next : each)));

  return (
    <SettingsGroup
      label="For every agent"
      description="Gram gives these to every agent it runs on this computer."
      keywords={["mcp", "servers", "shared", "every agent", "antigravity", "grok", "opencode"]}
      card={false}
    >
      <div className="flex flex-col gap-2" data-testid="shared-servers">
        {query.isPending ? (
          <p className="px-1 text-meta text-muted-foreground">Reading the list…</p>
        ) : query.isError ? (
          <p
            className="flex items-start gap-2 px-1 text-meta text-muted-foreground"
            data-testid="shared-servers-unavailable"
          >
            <CircleSlash aria-hidden className="mt-0.5 size-icon-row shrink-0" />
            <span>Couldn&rsquo;t read this list here. {errorMessage(query.error)}</span>
          </p>
        ) : (
          <>
            <form className="flex flex-col gap-2" onSubmit={add}>
              <div className="flex items-center gap-2">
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
                {pasted !== undefined && !("error" in pasted) && (
                  <Button type="submit" size="sm" pending={save.isPending} pendingLabel="Adding…">
                    Add
                  </Button>
                )}
              </div>
              {read !== undefined &&
                ("error" in read ? (
                  <p
                    id={errorId}
                    role="alert"
                    className="flex flex-wrap items-center gap-x-2 text-meta text-destructive"
                  >
                    <span>{read.error}</span>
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
                    server={read.server}
                    host={read.host}
                    renaming={name !== undefined}
                    name={name ?? read.server.name}
                    nameError={misnamed === undefined ? undefined : nameErrorId}
                    onRename={setName}
                  />
                ))}
              {misnamed !== undefined && (
                <p id={nameErrorId} role="alert" className="text-meta text-destructive">
                  {misnamed}
                </p>
              )}
            </form>
            {notRevoked.map((each) => (
              <p
                key={each.name}
                className="text-meta text-status-needs"
                data-testid="shared-server-not-revoked"
              >
                Gram signed out of {each.name} here, but{" "}
                <span className="font-mono [overflow-wrap:anywhere]">
                  <SpelledText pieces={spell(each.at)} />
                </span>{" "}
                didn&rsquo;t confirm it revoked Gram&rsquo;s access. Remove Gram from the apps your
                account there has allowed.{" "}
                <Button
                  size="sm"
                  variant="link"
                  className="h-auto p-0 align-baseline"
                  onClick={() => forgetNotRevoked(queryClient, each.name)}
                >
                  Dismiss
                </Button>
              </p>
            ))}
            {save.error && (
              <p role="alert" className="text-meta text-destructive">
                {errorMessage(save.error)}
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
                {shown.map(({ entry, index }) => {
                  const server = entry.server;
                  return (
                    <li
                      key={`${index}:${server.name}`}
                      data-testid="shared-server"
                      data-status={entry.status}
                      aria-label={server.name}
                      className="flex flex-col gap-2 px-3 py-2"
                    >
                      {entry.status === "confirmed" ? (
                        <ConfirmedServerRow
                          entry={entry}
                          agents={agents}
                          busy={save.isPending}
                          agentsMenu={
                            <AgentsMenu
                              entry={entry}
                              server={server}
                              busy={save.isPending}
                              onChange={(next) => replace(index, next)}
                            />
                          }
                          removeActions={removeAction(index, server.name)}
                          onSave={(next) =>
                            save.mutateAsync(servers.map((each, i) => (i === index ? next : each)))
                          }
                        />
                      ) : (
                        <Unconfirmed
                          key={canonicalSharedList([server])}
                          entry={entry}
                          twin={twins(server.name)}
                          busy={
                            save.isPending ||
                            (confirm.isPending && confirm.variables?.name === server.name)
                          }
                          disabled={confirm.isPending}
                          error={
                            confirm.error !== null && confirm.variables?.name === server.name
                              ? errorMessage(confirm.error)
                              : undefined
                          }
                          onConfirm={() => confirm.mutate(server)}
                          actions={removeAction(index, server.name)}
                        />
                      )}
                      {removing?.index === index && removing.name === server.name && (
                        <ConfirmStrip
                          label={`Remove ${server.name}`}
                          message={[
                            `Remove ${server.name}? No agent gets it from its next session. Each agent's own servers stay.`,
                            keptCredentialFate(entry, true),
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          confirm="Remove server"
                          busy={save.isPending}
                          onConfirm={() =>
                            save.mutate(
                              servers.filter((_, i) => i !== index),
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
          </>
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
  nameError,
  onRename,
}: {
  server: SharedMcpServer;
  host: string | undefined;
  renaming: boolean;
  name: string;
  nameError: string | undefined;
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
              className="h-6 w-40 rounded-md border border-input bg-transparent px-1.5 font-mono text-meta text-foreground outline-none focus-visible:border-ring aria-invalid:border-destructive"
              value={name}
              autoFocus
              aria-invalid={nameError !== undefined}
              {...(nameError === undefined ? {} : { "aria-describedby": nameError })}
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
              className="h-auto p-0 align-baseline max-sm:mt-1 max-sm:block sm:inline"
              onClick={() => onRename(name)}
            >
              Rename
            </Button>
          )}
        </p>
        <p
          className="font-mono break-words text-foreground"
          aria-label={remote ? "Reaches" : "Runs"}
        >
          <SpelledText pieces={whereSpelled(server)} />
        </p>
        {hasMarks(whereSpelled(server)) && <p className="text-status-needs">{MARKED}</p>}
      </div>
    </div>
  );
}

function AgentsMenu({
  entry,
  server,
  busy,
  onChange,
}: {
  entry: SharedMcpServerEntry;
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
            {agentNotGiven(entry, agent) !== undefined && (
              <span className="text-muted-foreground"> · {agentNotGiven(entry, agent)}</span>
            )}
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

function DefinitionList({ lines }: { lines: ReadonlyArray<DefinitionLine> }) {
  return (
    <ul className="flex flex-col gap-0.5 font-mono break-words">
      {lines.map((line) => (
        <li key={spelledKey(line.now)} className="flex flex-col">
          <span className="text-foreground">
            <SpelledText pieces={line.now} />
          </span>
          {line.was !== undefined && (
            <span className="text-muted-foreground">
              You confirmed: <SpelledText pieces={line.was} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Unconfirmed({
  entry,
  twin,
  busy,
  disabled,
  error,
  onConfirm,
  actions,
}: {
  entry: SharedMcpServerEntry;
  twin: boolean;
  busy: boolean;
  disabled: boolean;
  error: string | undefined;
  onConfirm: () => void;
  actions: ReadonlyArray<RowAction>;
}) {
  const server = entry.server;
  const statusId = useId();
  const settled = useSettled(SETTLE_MS);
  const unconfirmable = twin ? undefined : whyNotConfirmable(server);
  const marked = hasMarks(whereSpelled(server));
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5 text-meta">
        <span className="font-mono">{server.name}</span>
        <span id={statusId} className="text-status-needs">
          {twin
            ? `More than one server is named ${server.name}, so no agent gets any of them. Remove the ones you don't want.`
            : unconfirmable !== undefined
              ? `${entry.status === "new" ? "Added" : "Changed"} outside Gram, and Gram can't give it to agents as it's written: ${unconfirmable} Remove it, and add it again here if you want it.`
              : entry.status === "new"
                ? "Added outside Gram. No agent gets it until you confirm it, as it reads here."
                : `Changed outside Gram. No agent gets it until you confirm it, as it reads here.${
                    keptCredentialFate(entry) === undefined ? "" : ` ${keptCredentialFate(entry)}`
                  }`}
          {marked && ` ${MARKED}`}
        </span>
        <DefinitionList lines={definitionLines(server, entry.confirmedAs)} />
        {error !== undefined && (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </div>
      {!twin && unconfirmable === undefined && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Confirm ${server.name}`}
          aria-describedby={statusId}
          disabled={disabled || !settled}
          title={settled ? undefined : "Confirm waits a moment after what it confirms changes."}
          pending={busy}
          pendingLabel="Confirming…"
          onClick={onConfirm}
        >
          Confirm
        </Button>
      )}
      <RowMenuButton label={`${server.name} actions`} actions={actions} />
    </div>
  );
}

/**
 * A server from an agent's own config, offered for every agent: what will be added, word for word
 * and from which agent's config, before it is; added as shown, or refused with why.
 */
export function ShareStrip({
  server,
  from,
  onDone,
}: {
  server: SharedMcpServer;
  /** The agent whose config it comes from, as Settings names it. */
  from: string;
  onDone: () => void;
}) {
  const { servers, save } = useSharedServers();
  const settled = useSettled(SETTLE_MS);
  const checked = checkAddition(server, servers);
  const refusal = "error" in checked ? checked.error : undefined;
  const adding = "server" in checked ? checked.server : server;
  const remote = server.server.type === "http";
  const Icon = remote ? Globe : SquareTerminal;
  return (
    <div
      role="group"
      aria-label={`Use ${server.name} for every agent`}
      data-testid="share-strip"
      className="flex flex-col gap-2 rounded-md border border-border p-2 text-meta"
    >
      <div className="flex items-start gap-2 text-muted-foreground">
        <Icon aria-hidden className="mt-0.5 size-icon-row shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <p>
            Add <span className="font-mono text-foreground">{server.name}</span> for every agent, as{" "}
            {from}&rsquo;s config has it.{" "}
            {remote
              ? "A remote server each agent reaches:"
              : "A program each agent's session runs on this computer:"}
          </p>
          <p className="font-mono break-words text-foreground">
            <SpelledText pieces={whereSpelled(adding)} />
          </p>
          {hasMarks(whereSpelled(adding)) && <p className="text-status-needs">{MARKED}</p>}
        </div>
      </div>
      {(refusal ?? save.error) !== undefined && (refusal ?? save.error) !== null && (
        <p role="alert" className="text-destructive">
          {refusal ?? errorMessage(save.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {refusal === undefined && (
          <Button
            size="sm"
            disabled={!settled}
            title={settled ? undefined : "Add waits a moment after what it adds changes."}
            pending={save.isPending}
            pendingLabel="Adding…"
            onClick={() => save.mutate([...servers, adding], { onSuccess: onDone })}
          >
            Add for every agent
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={save.isPending} onClick={onDone}>
          {refusal === undefined ? "Cancel" : "Close"}
        </Button>
      </div>
    </div>
  );
}
