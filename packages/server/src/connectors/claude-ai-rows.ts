import type { ConnectorStatus } from "@gram/agents";
import type { ConfiguredServer, SeenConnector } from "@gram/contracts";

/** A claude.ai connector as a row of Claude Code's, known by name alone. */
export const hostedRow = (name: string): ConfiguredServer => ({
  name,
  transport: "other",
  scope: "claudeai",
  carriesValues: false,
});

/** A claude.ai connector as a running Claude thread reports it. */
export const liveRow = ({ name, url, tools, claudeAi }: ConnectorStatus): ConfiguredServer => ({
  ...hostedRow(name),
  ...(url === undefined ? {} : { url }),
  ...(tools === undefined ? {} : { tools }),
  ...(claudeAi === undefined ? {} : { claudeAi }),
});

/** A claude.ai connector as a Claude thread last reported it, as of then. */
export const seenRow = ({
  name,
  status,
  seenAt,
  url,
  id,
  tools,
}: SeenConnector): ConfiguredServer => ({
  ...hostedRow(name),
  ...(url === undefined ? {} : { url }),
  ...(tools === undefined ? {} : { tools }),
  ...(id === undefined ? {} : { claudeAi: { id } }),
  seenAt: new Date(seenAt).toISOString(),
  ...(status === "connected"
    ? { signedIn: true }
    : status === "needs-auth"
      ? { signedIn: false }
      : {}),
});
