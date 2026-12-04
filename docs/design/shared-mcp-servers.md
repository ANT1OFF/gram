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
    | { type: "http"; url: HttpUrl; headers?: HeaderName[]; oauth?: true }
    | { type: "stdio"; command: string; args?: string[]; env?: EnvName[] };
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
- **Header and env values** never sit in the list. It names the headers and variables a server
  needs, and whether it signs in with OAuth. The values are in Gram's key vault, bound to the
  server's exact address ([credentials](#credentials)).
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

A confirmed row with a key or a sign-in says how it stands under its address: what Gram adds
from its key store, "Signed in at" the issuer's host, what it still needs (with Add key or Sign
in beside the agents menu), that the server refused its key or couldn't be reached on the last
call, or that Gram can't read its key store. A key is entered once in the row's strip, into a
password field, and never shown again; the strip says that a value under 8 characters, a
number, `true` or `false` is taken out of agents' messages only after its `NAME=` or `NAME:`.
The row's menu adds a key (naming a header or variable the definition gains), replaces or
removes one, turns on Sign in with OAuth, and signs out. Sign in names the host the sign-in
happens at before the browser opens, and says when it isn't the server's own host; where the
server registers no client, it names the issuer and the redirect address and takes the client
ID and secret for that issuer alone. A folded line under the row names the agents and folders
that don't get it (`valuesNotFor`) and why, and for a program with values lists the project
folders not yet trusted, each with Trust.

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

No-auth http servers and stdio servers without env values need no credential. Gram keeps a
server's key or sign-in once, and every agent that is given the server can use it: Antigravity
and Grok included, though ACP gives them only an address and headers. An http server is reached
through a proxy on Gram's own loopback port, so no agent ever holds its key or token. A stdio
server is a program the agent runs, so its env values go into the agent's session.

### What the list holds and what the vault holds

The list names what a server needs and never a value:

- `headers`: header names a static key goes in (`Authorization`, `X-Api-Key`). A name is an
  HTTP token. Names the proxy sets itself or that change how a request is framed are refused
  (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Content-Type`, `Accept`,
  `Mcp-Session-Id`, `Mcp-Protocol-Version`).
- `oauth: true`: Gram signs in to it. An OAuth server can't also name `Authorization`.
- `env`: variable names for a stdio server, `[A-Za-z_][A-Za-z0-9_]{0,127}`. Names that choose
  which code a program loads are refused (`PATH`, `LD_*`, `DYLD_*`, `NODE_OPTIONS`,
  `PYTHONPATH`, `PYTHONSTARTUP`).

These names are part of the confirmed definition. `canonicalEntry` gains them only when present,
so an entry confirmed before keeps its canonical form and stays confirmed. A planted or changed
name makes the entry unconfirmed, as an address does.

The vault holds the values, bound to the server's **address**: an http server's URL, or a stdio
server's command and arguments.

- `mcp-values:<sha256 of the address>` holds `{ for: address, values: { [name]: value } }`.
- `mcp-oauth:<sha256 of the URL>` holds `{ for: url, issuer, client, tokens }`: the client
  registration (id, secret if any, redirect URI), and the access token, refresh token, expiry
  and scope.

A value reaches a session only through an entry that is confirmed, names that value, and has
exactly the address in the record's `for`. One rule decides it (`credentialsFor`, beside
`confirmedSharedServers`), and nothing else reads these refs:

- A planted entry, or a confirmed one re-pointed elsewhere, never receives a value. That holds
  even after the person confirms it: the value was entered for the old address, so the row asks
  for it again.
- A rename keeps the address, so the key follows the server.
- Two entries with one address share its values, which go to the same server either way.

### Entering, rotating and removing a value

- `connectors.shared.setValue { server, name, value }` and `connectors.shared.removeValue
  { server, name }` are local-app only, like the other `connectors.shared.*` RPCs. `server` is
  the definition the person was shown. It must be stored exactly so, alone under its name, and
  confirmed, or the call is refused with `NOT_AS_SEEN`.
- The value travels once from the window to the server, as a `Redacted` field the RPC log
  never prints. Nothing ever returns it: `state` says per name only `set` or `missing`, and per
  OAuth server its sign-in state.
- A value with a line break, a control character, or `${`, `{env:` or `{file:` in it is
  refused. Claude Code and OpenCode would fill those in, and what runs must stay what the
  person typed.
- Rotating writes a new value over the old one. A proxied server uses it from the next request.
  For a stdio server, the list's existing restart path restarts that server's sessions once they
  are idle.
- Removing a server in a save deletes the records of every address no remaining entry has. For
  OAuth, Gram also revokes the grant where it can ([OAuth](#oauth-servers)).
- An entry that needs a value Gram doesn't have is withheld from sessions, and its row says so.
  An OAuth server is withheld until it is signed in.

### The proxy

An http server with `headers` or `oauth` is given to a session as
`http://127.0.0.1:<port>/mcp/shared/<name>`, with `Authorization: Bearer <session token>`. The
proxy runs on Gram's own HTTP server:

- **Loopback only.** The server already listens on `127.0.0.1` and checks `Host`. The proxy
  route also refuses any peer whose address isn't loopback, so a deployment that listens
  elsewhere doesn't expose it.
- **A token per session.** Each session open that is given a proxied server gets a fresh
  256-bit token (`SharedProxyTokens`), bound to its thread. Every open revokes the thread's
  previous token, whether or not it is given a proxied server, which ends what that token still
  streams. A token is also revoked when its session ends, when its thread closes, and when Gram
  restarts. It is a different token from the app-tools bearer, so it can't call Gram's tools, and
  the app-tools bearer can't reach a shared server. Behind a fronted deployment, and from the
  paired-phone listener, the proxy refuses every request. A session has at most 16 requests in
  flight; the proxy waits 30 s for a request's body and 60 s for a server to start answering. A
  key the server echoes in an answer is replaced by its name before the agent reads it.
- **Checked on every request.** The proxy finds the token's thread and runs that thread's
  delivery decision again (`policyFor`'s `sharedMcpServers`, the same call `audienceOf` makes
  for app tools). It forwards only when the named server is in that decision now and its
  credential passes `credentialsFor`. So the per-agent toggles, the workspace's allow/deny, the
  role rules, confinement and the machine apply on each request, not only at open. A name that
  is unknown, withheld or another thread's gets the same 404 as a name that doesn't exist, and
  no route lists servers.
- **Forwarding.** POST, GET (an SSE stream) and DELETE go to exactly the confirmed URL. The
  agent adds no path or query. A request keeps only `Content-Type`, `Accept`,
  `Mcp-Protocol-Version`, `Mcp-Session-Id` and `Last-Event-Id`, and gets the key or token from
  the vault. The agent's `Authorization` is never passed on. A response keeps only
  `Content-Type`, `Mcp-Session-Id` and `Cache-Control`. A body is at most 8 MB, as app tools
  forward.
  - Redirects are not followed.
  - A non-2xx answer is not passed through: its body may echo the request. The agent gets a
    JSON-RPC error that names the status and where to fix it ("Sign in again in Settings →
    Connectors").
  - The proxy never answers the agent with an upstream `401` or `WWW-Authenticate`. Claude Code
    and others would start a sign-in of their own against the proxy.
  - A stream is aborted when its token is revoked or the agent disconnects.
  - Only Streamable HTTP is proxied. A server that speaks only the old SSE transport stays in an
    agent's own config.
- **What it learns.** The last upstream outcome per server is kept in memory for the row:
  working, key refused (401 or 403), needs sign-in, or failing (network or 5xx), each with its
  time.

### OAuth servers

Gram is the OAuth client and follows the MCP authorization spec:

- **Discovery.** Gram probes the URL with an unauthenticated `initialize` when the person adds
  the server or presses Sign in, never on its own. A `401` names the protected-resource metadata
  (RFC 9728) in `WWW-Authenticate`. Without that, Gram tries the `.well-known` path for the URL
  and then the root. The metadata's `resource` must be the server: its URL, or a path above it on
  the same origin, as the MCP SDK reads it. The metadata names the authorization server, whose
  metadata comes from RFC 8414 or OpenID discovery and must match its issuer. Gram refuses an
  authorization server that doesn't list `S256` PKCE, and any endpoint that isn't `https`. Plain
  `http` is allowed only when the MCP server is on loopback itself.
- **Where a sign-in may reach.** Every request of a sign-in (metadata, registration, token,
  revocation) goes only to a public address, unless it is to the confirmed server's own host. A
  loopback, private (RFC 1918, ULA), link-local (the cloud metadata address included), CGNAT,
  multicast or reserved address is refused, as written and after DNS. The check is made on the
  addresses Gram connects to, so a name can't resolve to one address when checked and another
  when connected. No request follows a redirect, each gives up after 10 s, and an answer over
  1 MB is refused, so a hung refresh holds no proxied request for long.
- **Registration.** Dynamic client registration (RFC 7591), as a public client (`client_name:
  "Gram"`, `token_endpoint_auth_method: "none"`, the authorization-code and refresh-token
  grants, the loopback redirect URI). The registration is kept in the server's
  `mcp-oauth:` record and reused. A server with no registration endpoint answers Sign in with
  where to register an OAuth app for Gram, and the redirect address to give it:
  `http://127.0.0.1/callback`, any port (RFC 8252). The person signs in again with its client ID,
  and its secret if it has one. Both are kept in the record, reused for later sign-ins, and never
  sent back. A provider that pins the redirect to one port can't be signed in to this way.
  - A client the person gives is bound to the issuer Gram named when it asked for one. If the
    server names another issuer by then, the client isn't sent anywhere: Gram asks again, naming
    the new issuer and the one the client was for.
  - When a later sign-in finds the server signing in at another issuer, Gram signs out at the old
    one (revoking there, with its own client) and forgets its client and tokens before going on.
- **The flow.** Authorization code with PKCE (S256) and a random `state`. `resource` (RFC 8707)
  is the server's URL, in both the authorization and the token request, so the token is for that
  server only. The scope is the one the `401` names, or `scopes_supported`, or none.
  - The desktop opens the authorization URL in the person's browser, as OpenRouter's sign-in
    does.
  - The redirect lands on a one-shot listener on `127.0.0.1`. It closes after one callback or
    10 minutes, and checks `state`, and `iss` where the server sends it (RFC 9207). Where its
    metadata says it sends `iss`, a code without one is refused.
  - The listener tries the port it registered first. When that port is taken, Gram registers
    again with a new one.
  - The verifier and state stay in the server's memory only.
  - Errors never quote the provider's answer, which may echo the code.
- **Refresh.** When the token has under a minute left, or the server answers `401`, the proxy
  refreshes once, one refresh per server at a time, keeping a rotated refresh token. It then
  retries the request once (the body is buffered). An `invalid_grant` means needs sign-in.
  Anything else means failing, and the tokens are kept.
- **Sign out.** Gram revokes the refresh token and then the access token at the server's
  `revocation_endpoint` (RFC 7009), where it lists one, and deletes the record. Without that
  endpoint, the row says to revoke Gram's access at the provider, naming its host.
  - Sign-out wins. Each URL has a generation that sign-out (and removal in a save) moves on
    before anything else, and again as it forgets the record; a refresh or sign-in writes its tokens only under the generation it
    began in, under one lock per URL, and otherwise revokes what it got and keeps nothing. Sign-out
    also closes a sign-in's listener, and a sign-in that finishes keeps its tokens only while the
    server is still in the confirmed list.
- **Scope of one sign-in.** The token belongs to the person, not to a thread. A session reaches
  it only through the proxy, under the same delivery decision as any shared server, checked per
  request. One sign-in works in every agent and thread that is given the server, and only there.
- Helper consent is not involved: this is a tool server the person added, not a helper.

### How each agent gets them

Values and tokens reach the agent process by a route other OS users can't read, never a command
line:

| Agent             | Proxied http (session token)                                                             | stdio env values                                             |
| ----------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Antigravity, Grok | ACP `session/new` and `session/load` `headers`, over the agent's stdin                   | ACP `env`, over stdin                                        |
| Claude Code       | `mcpServers` with `mcpServersDelivery: "initialize"`, over stdin                         | the same                                                     |
| Codex             | the thread's `config.mcp_servers` overrides, `http_headers`, over the app-server's stdin | `env`, the same (never `env_vars` or `bearer_token_env_var`) |
| OpenCode          | none (below)                                                                             | none (below)                                                 |

- **Claude Code.** The SDK's default `mcpServersDelivery: "argv"` puts `headers` and `env` on
  the CLI's command line, where other users of the machine can read them. A session with a
  credentialed entry uses `"initialize"`, which the installed Claude Code must support. With an
  older one, those entries are left out for Claude Code and the row says to update it.
- **OpenCode gets no stdio server with values.** It starts every MCP server, LSP and formatter
  with its own whole environment, `OPENCODE_CONFIG_CONTENT` included, so one server's values
  would reach every program it starts. Its password-protected `GET /api/config` returns them
  too. The same holds for a proxy token, so it gets no proxied server either. It gets such
  servers once each one can be started with its own values alone (a per-server launcher).
- **A stdio server with values runs only in a folder the person said they trust.** `npx`,
  `bunx` and `pnpm dlx` prefer the folder's `node_modules`, `python -m` its modules, `uv run`
  its project, `node <file>` its files, so a repository could run its own program in place of
  the confirmed one, with the values. Trust is explicit (`folderTrustedForValues`): the
  project's folder trusted in so many words, the checkout neither someone else's tree nor a
  worktree Gram doesn't vouch for. A folder never asked about counts as not trusted, so the
  values row offers trusting it. Projects added before folder trust existed were all marked
  trusted when it arrived, so for those the answer was not asked folder by folder. Explicit trust is the whole rule. A neutral working folder doesn't close this: `npx` walks up from it to the first `node_modules` it finds, so a folder under the shared temp directory hands the choice of program to anyone who can write there. Neither Claude Code's nor ACP's stdio config takes a working folder anyway, and wrapping the confirmed command in a launcher would make what runs differ from what was confirmed. `valuesWithheld` decides both rules, in one place, and the row lists them.
- **Nothing an agent says carries a value.** Every event a session sends (a notice, an exit
  reason, a server's stderr in a startup failure), its startup failure, and each connector's
  error pass through one scrubber (`sharedValueScrubber`) that replaces each value the session
  was given with the server's name. It scrubs only free text: message, reasoning and plan text, tool output, and error, notice and exit text. It never touches a field the server stores or acts on (a model, a folder, an id, a name, a status), nor a word the event schema fixes. A tool's input is not scrubbed. A
  value of 8 characters or more that isn't a number or a JSON literal is replaced wherever it
  appears, as given and as JSON and a URL escape it; a shorter one (`READ_ONLY=true`) only after
  its variable's `NAME=` or `NAME:`, and the values row says so. A value re-encoded otherwise
  (base64, hex, upper case), cut short or split across messages is not caught.
- The values pass through this machine's own host process (`HostSessionOpen`), never a joined
  machine's: `sharedServersForSession` gives a remote session none. A test holds the host
  protocol to it.
- **Persistence.** Each agent was checked with a synthetic value for whether it writes a
  server's env into its own files. Claude Code 2.1.332 (a run, its transcript and MCP logs),
  Codex 0.172.0 (`thread/start`) and OpenCode 2.4.2 (`serve` and a new session) wrote none.
  Antigravity 1.5.23 and Grok 1.0.97 refuse `session/new` without a sign-in, and Codex writes its
  rollout only once a turn runs, so those three are for a signed-in check by hand. Gram's own
  host process keeps sessions in memory only. A proxy token written to disk is dead once its
  session ends.

### What an agent can and cannot read

- **It can** use every server its session is given. That includes calling the proxy itself with
  its session's token, which it can find in its own process.
- **It can** read the env values of the stdio servers it runs. The program runs as the person,
  under the agent, and its environment is readable to the same user.
- **It can't, through Gram,** read an http server's key or OAuth token. Those stay in the vault
  and in Gram's server process. It also can't read another thread's token, reach a server its
  session isn't given, or list the servers there are. No setting, `state`, event, log,
  diagnostic, proposal card or transcript Gram writes holds a value.

### Threat model

| Who                                                  | What stops them                                                                                                                                                                                                                                                                               | What remains                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another OS user on the machine                       | The proxy needs a session token. Values and tokens travel over stdin or an owner-only environment, never a command line. The vault and data folder are owner-only.                                                                                                                            | None known.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The network, a tailnet included                      | The proxy refuses peers that aren't loopback, and the server checks `Host`.                                                                                                                                                                                                                   | None known.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A web page in the person's browser                   | It has no token. `Authorization` forces a CORS preflight, which the proxy doesn't grant, and the `Host` check stops DNS rebinding.                                                                                                                                                            | None known.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A repository the person opens                        | A stdio server with values runs only in a folder the person said they trust. Env names that choose the program, its packages or what it trusts (`ENV_CHOOSING_CODE`) are refused.                                                                                                             | In a trusted folder, a launcher still resolves from it: trusting a folder trusts what it ships, and what an agent working there writes into it (`node_modules/.bin`, say) for a later session.                                                                                                                                                                                                                                                                                     |
| A program that edits the settings store              | Values are bound to the address and given only to confirmed entries. Setting a value needs a confirmed row as shown.                                                                                                                                                                          | As for [the confirmed list](#threat-model-of-the-confirmed-list).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| A joined or provisioned machine                      | It is given no shared server, so no value or token.                                                                                                                                                                                                                                           | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A malicious MCP server                               | It gets only the token issued for its own URL (`resource`), and its metadata must describe that URL. Redirects aren't followed, its error bodies aren't passed on, and the sign-in endpoints it names can't reach this computer's network.                                                    | Its 2xx answers reach the agent as any server's do. If it echoes the token there, the token reaches the transcript.                                                                                                                                                                                                                                                                                                                                                                |
| A malicious authorization server                     | Endpoints must be `https` and reach no address inside this computer's network, the issuer must match, a client the person gave goes only to the issuer it was given for, a sign-in has its own `state` and listener, and `iss` is checked where it is sent and required where it is promised. | The person signs in at the host the row and the browser show. Gram can't judge that host for them.                                                                                                                                                                                                                                                                                                                                                                                 |
| An agent in a thread, a prompt-injected one included | It reaches only its session's servers, checked per request. Other names get a 404, and its token can't call app tools.                                                                                                                                                                        | Same-user programs are trusted at the OS level ([security model](../SECURITY_MODEL.md)). An unconfined agent can read stdio env values, read other agent processes' environments (an OpenCode thread's token, for example), and, on Windows and on Linux with an unlocked keyring, decrypt the vault as it can gateway keys. Per-session tokens keep threads apart against mistakes and against an agent held to its tools, not against one that sets out to read other processes. |
| An old copy of the vault put back                    | It restores a value or token that was valid once.                                                                                                                                                                                                                                             | The provider's own revocation is what ends a grant.                                                                                                                                                                                                                                                                                                                                                                                                                                |

The alternative was to let each agent sign in itself, with a Sign in per agent on the row and
each agent keeping its own token. It was not chosen because ACP gives Antigravity and Grok an
address and headers only: they can't sign in, and OAuth servers would stay out of reach for the
agents this work is for.

## Steps

1. The list (contracts, storage, `connectors.shared.set`), delivery to the ACP agents, and the
   Settings section, built from the mock. Antigravity gets no-auth and stdio servers.
2. Delivery to Claude Code and Codex by injection, collision handling, and OpenCode wired up
   with app tools and the list.
3. Credentials, a pull request per invariant:
   1. Values for stdio servers: the names in the list, the values in the vault, delivered as the
      server's env to confirmed entries on this machine only, never returned after entry; rotation
      and removal.
   2. The proxy for http servers with a static header: the agent never holds the key.
   3. OAuth through the proxy: one sign-in, the token in the vault, refresh, sign-out, and the
      row's state.
   4. Settings: add a key or sign in on the row, see its state, sign out or remove the key.

Each step's tests try to break an invariant: an agent can't add, enable or re-point a server;
the ACP agents read no CLI config; a value appears in no event, log or card; the filters and
roles apply to shared servers as to the agent's own; an embedder with one machine server and
no list gets byte-identical session configs.
