# Shared MCP servers: handoff

Built from v4 (B Summary) in `apps/web/src/settings/shared-servers-section.tsx`.

- The paste field, its preview and Enter: `SharedServersSection`, with `readPaste` naming the
  server from its address or the package it runs.
- A row's agents menu: `AgentsMenu`, over the kit's `MenuCheckboxItem`, with "Give to every agent"
  and "Turn off for every agent" below the agents, as the rating of v3 asked.
- The per-agent table moved under "In each agent's own config", unchanged but for "Use for every
  agent" under a server Gram can copy, and its cell in `connector-cell.tsx`.
- From the rating of v3: a program's whole command line in the preview, a refused paste offers
  the per-agent form, the menu is named for its server, the empty list says "No shared servers
  yet", and a filter shows past eight servers.
- A server not confirmed here (`status` new or changed): `Unconfirmed`, with its exact command or
  address, what was confirmed before, a Confirm (`connectors.shared.confirm`) and Remove.
- Not built: a health state per row (Gram learns it only from a running session), and the
  key and sign-in rows, which wait for step 3.
