# Shared MCP servers

[Up: docs](../README.md)

You add an MCP server once, in Settings → Connectors or by approving an agent's proposal, and
every agent Gram runs gets it when its session starts: Claude Code, Codex, Antigravity, Grok
Build and OpenCode. Today a server lives in one agent's own config. Gram writes it there and
the agent keeps the server and its sign-in. Antigravity and Grok run in a home Gram owns, so
the user's CLI configs never reach them. They get only Gram's app tools and at most one
profile or machine server, and OpenCode gets no MCP server at all.

This note describes the list Gram owns, how each agent receives it, and the credential question.
The per-agent servers keep working as they are: the list sits beside them and replaces nothing.

## The list

```ts
SharedMcpServer = {
  name: McpServerName;           // [A-Za-z0-9_-]{1,64}, unique in the list, not gram…
  server:
    | { type: "http"; url: HttpUrl; headers?: Record<string, SecretRef> }
    | { type: "stdio"; command: string; args?: string[]; env?: Record<string, SecretRef> };
  off?: boolean;                 // switched off everywhere, kept in the list
  offFor?: AgentKind[];          // switched off for these agents; a new agent gets it
}
```

- **Where it is stored.** `AgentSettings.sharedMcpServers`, in the settings file the server already
  writes, kept undecoded there (`sharedMcpServersOf` decodes it) so its schema stays out of the
  first paint. It is left out of `SettingsPatch`, as `codexRuntime` is, settings by chat refuses
  it as user-only, and `settings.get` never sends it. Only `connectors.shared.state` reads it and
  only `connectors.shared.set` changes it, both from this computer's app alone. A save replaces
  the list whole, checked whole, and names the revision it was made from: a save from a window
  that read an older list is refused rather than undo what changed since.
- **Only what the person confirmed reaches an agent.** The settings file is one any program
  running as the person can write, an agent with Bypass included. So Gram keeps the servers the
  person confirmed in its key vault (`SharedSeal`), and one rule decides delivery
  (`confirmedSharedServers`): a stored server reaches an agent only when it is exactly a
  definition the person confirmed, under a name no other stored server has. One rule decides
  confirmation (`confirmShared`): what is confirmed is a definition the person wrote or was
  shown, checked as a save checks it, and kept exactly.
  - A save confirms a server it adds under a new name, and a change to one that was confirmed
    and alone under its name. A planted, changed or duplicated server stays unconfirmed however
    the save treats it.
  - `connectors.shared.confirm` carries the definition the person was shown, and is refused
    unless that is exactly what is stored, alone under its name, and it passes the checks.
  - `connectors.shared.state` says of each stored server whether it is confirmed, new, or
    changed (with what was confirmed), and Settings shows an unconfirmed one with its exact URL
    or command and a Confirm.
  - When the vault can't be read or written, nothing is saved or confirmed.
- **Header and env values** never sit in the list. Each is a `SecretRef` naming an entry in
  Gram's key vault ([credentials](#credentials)). Until that lands (step 3), a server with
  values can't be added to the list; it still goes into an agent's own config as today.
- **User scope with workspace narrowing.** The list is user-wide. A workspace narrows it with
  its existing Connectors allow/deny filter (`workspace.connectors`). A shared server is
  matched by its name and address exactly like one an agent already has, so no second filter
  exists.
- **Adding.** Done by the user in Settings, or through an approved `mcp_server_propose` card that
  names "Every agent" as its target. The proposal rules stay: a proposal carrying a credential
  is refused, a stdio server's card says it runs a program on this machine, and nothing changes
  until the user approves.

## Delivery

At every session open, the server decides the session's shared servers in one place
(`sharedServersForSession`), before anything is sent to the host that runs it:

1. Only a session on this machine gets any. On another machine, `localhost`, a private address
   or a program could mean something else, or nothing.
2. A confined session (`confineWrites`) or a memory update gets none, as with the machine
   server.
3. An orchestrator gets them only where its connectors are listed ([roles](#roles)).
4. Take the entries that are on, and not off for the thread's agent.
5. Apply the session's lists: the workspace's allow/deny, the role's defaults, and a profile's
   hold, by name or address with a deny winning. A profile thread is held to its one server by
   address, so it gets no shared server unless the profile's address matches. That keeps the
   rule that a profile only narrows.
6. Drop an entry whose name is reserved (`gram…`) or the session's profile or machine server's.

The host then leaves out an entry whose name a server it adds holds:

- Gram's app tools, which an ACP agent names per session
- the machine's own server, whether or not this session is given it
- a server of the same name in the agent's own config ([name collisions](#name-collisions))

The result is `OpenSessionOptions.sharedMcpServers`. Each adapter turns it into its own shape:

| Agent       | How it gets the list                                                                                                                                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Antigravity | ACP `session/new` and `session/load` `mcpServers`, beside app tools and `mcpServer`: `http` with `headers`, `stdio` with `command`, `args`, `env`                                                                                                                |
| Grok Build  | the same ACP path                                                                                                                                                                                                                                                |
| Claude Code | the SDK's `mcpServers` option (no write to `~/.claude.json`), beside app tools and `mcpServer`                                                                                                                                                                   |
| Codex       | the thread's `config.mcp_servers` overrides (no write to `config.toml`): `url` + `http_headers`, or `command` + `args` + `env`                                                                                                                                   |
| OpenCode    | `OPENCODE_CONFIG_CONTENT` of the thread's own `opencode serve`: `mcp.servers` entries `remote` (`url`, `headers`) or `local` (`command[]`, `environment`), with Gram's app tools as one more `remote` whose bearer is in a variable the agent's shell never sees |

`mcpServer` (a profile's or a machine's one server) is unchanged. A host that sets
`GRAM_HOST_MCP_SERVER` and has no list behaves exactly as now: `takesMachineServer` keys on
`mcpServer` alone, and an empty list adds nothing to any agent's config.

The list reaches the host through `HostSessionOpen.sharedMcpServers`. A host built before it drops
the field. Sessions on joined machines get none until a server can be marked as meaning the same
thing there.

### Roles

An orchestrator runs unattended and re-reads its tools all session. On any agent, it takes shared
servers only where its connectors are listed: Settings' orchestrator connectors, or its
workspace's allow list. A worker or plain thread takes them through its workspace's filter. A
dream never gets any.

### Name collisions

- Within the list, names are unique. Adding a taken name is refused in the form, before anything
  is written.
- A name starting with `gram`, in any case, can't be used. Gram serves its app tools as
  `gram`, or as `gram<hex>` on Antigravity, and Grok calls them `gram__…`. A shared server
  must never pass for them, approvals included.
- When the session's profile or machine server has the same name, that one wins and the shared
  entry is left out of that session.
- When the agent's own config has the same name, **the agent's own wins** and the shared entry is
  left out for that agent. Codex refuses to start on a duplicate name, and replacing the user's
  own entry under their feet would be a surprise. Codex's config is read already when a session
  narrows its servers, and Claude Code's comes from `claudeConfiguredServers`. Settings shows
  the overlap on the row ("Codex uses its own").
- OpenCode loads the user's own `~/.config/opencode` under Gram's inline config, which wins on a
  name. For OpenCode the same rule needs that config's server names read at open. Its
  allow/deny lists can only filter what Gram adds, and the workspace's Connectors field says so
  for OpenCode.

## What Settings shows

The shared list leads Settings → Connectors: one row per server, with its address or command,
one toggle per agent, a switch for the whole server, and remove. Adding takes a URL or a
command, guesses the name from it, and asks for nothing else unless a key is needed. The
per-agent servers stay below it as they are today. The page is mocked first
([mock-first](../orchestration/playbooks/mock-first.md)); the mock carries the detail.

Embedders that mount Settings see a new section above the existing table and no removed or
renamed `data-testid`.

### Threat model of the confirmed list

The guard is against an agent, or another program running as the person, editing Gram's
settings store to add a server, or change one, that would then run in every agent's sessions.
Such an edit reaches no agent until the person confirms it, and they see what changed first. It
rests on the key vault being harder to write than the settings store. On macOS it is: the
safeStorage key is a Keychain item another program can't read without a prompt. On Windows
(DPAPI) and on Linux with an unlocked keyring, a program running as the person can read that
key and forge the vault's entry, and on every system one that saved old copies of both files
can put them back. On Linux with the `basic_text` backend the vault refuses, so nothing is
confirmed and nothing is given. A server not under the desktop app keeps the vault in memory,
so its servers need confirming after each start. Beyond that, a program running as the person
that can read their keychain is out of what Gram can defend (see the
[security model](../SECURITY_MODEL.md)).

## Credentials

No-auth http servers and stdio servers without env values need no credential.

**Static values** (an API key in a header or env): Gram keeps them in its key vault, where gateway
keys already live (`KeyVault`: safeStorage on the desktop app, the bridge vault on a server
host), under `mcp:<id>:<header|env>:<name>`. A value leaves the vault only into the session's
own MCP config for that server. It never goes into settings, events, transcripts, logs, a
proposal card, `connectors.configured` (which reports `carriesValues` only) or a joined
machine: shared servers with values are delivered to sessions on this machine only.

**OAuth servers: Gram signs in once and proxies.** Gram runs the OAuth flow and keeps the token
in the vault. Every agent is given a loopback address on Gram's own MCP transport
(`/mcp/shared/<id>`), which requires the per-thread bearer Gram's app tools use. The proxy adds
the upstream token and forwards the stream. One sign-in works in every agent, Antigravity and
Grok included, and no agent ever sees the token.

- Gram becomes an OAuth client: discovery, dynamic client registration and refresh.
- A token Gram holds is reachable by every thread the server is delivered to. So the proxy
  checks the thread's bearer against the same filter as step 3 on every request, not only at
  open, and a dream or a confined session never has a bearer for it.
- Removing the server in Settings deletes its vault entry. The upstream grant is the user's to
  revoke at the provider, and Settings says so.
- Helper consent is not involved: this is a tool server the user added, not a helper.

The alternative was to let each agent sign in itself, with a Sign in per agent on the row and
each agent keeping its own token. It was not chosen because ACP gives Antigravity and Grok an
address and headers only: they can't sign in, and OAuth servers would stay out of reach for
the agent this work is for.

## Steps

1. The list (contracts, storage, `connectors.shared.set`), delivery to the ACP agents, and the
   Settings section, built from the mock. Antigravity gets no-auth and stdio servers.
2. Delivery to Claude Code and Codex by injection, collision handling, and OpenCode wired up
   with app tools and the list.
3. Static values in the vault, then the OAuth proxy.

Each step's tests try to break an invariant: an agent can't add, enable or re-point a server;
the ACP agents read no CLI config; a value appears in no event, log or card; the filters and
roles apply to shared servers as to the agent's own; an embedder with one machine server and
no list gets byte-identical session configs.
