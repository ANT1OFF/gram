# Shared MCP servers: brief

**Problem.** An MCP server lives in one agent's own config. Antigravity and Grok can't read
those configs, so a server added for Claude Code never reaches them, and adding it to every
agent takes a form per agent. The person wants to add a server once and have it everywhere.

**Who and where.** Anyone running more than one agent, in Settings → Connectors, and an agent
that proposes a server in a thread (`mcp_server_propose`).

**Must show.**

- A section for the servers Gram gives every agent, above today's per-agent table.
- Adding: paste a URL or a command, confirm, done. Gram works out the kind and the name, and
  every agent gets the server unless switched off.
- Which agents get each server, and switching one off for an agent.
- Switching a whole server off without removing it.
- A server already in an agent's own config shared with every agent in one action.
- What a workspace's Connectors filter leaves out, said where it matters.
- States: empty, the confirm step after a paste, a refused paste (a key in the URL, a name
  taken), a server switched off.
- Later (step 3, drawn as such): a server that needs a key, and one that needs a sign-in.
- The card an agent's proposal shows in the thread, for every agent.

**Out of scope.** The per-agent table's own look; the workspace Connectors field; the OAuth
proxy's own screens.

**Open questions, with the defaults taken.**

- Section title: "For every agent" (default) vs "Shared servers".
- New agents get a server unless it is switched off for them (default) vs opt in.
- A stdio server runs on this computer only, and the row says so (default).
