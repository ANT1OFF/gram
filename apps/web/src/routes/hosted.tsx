import { createFileRoute } from "@tanstack/react-router";

import { HostedPanePage, type HostedPaneSearch } from "@/orchestration/hosted-pane";

const text = (value: unknown, most: number): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= most ? value : undefined;

/** `?origin=<server>&workspace=<id>`: a hosted server's workspace, in the main pane. */
export const Route = createFileRoute("/hosted")({
  validateSearch: (search: Record<string, unknown>): HostedPaneSearch => {
    const origin = text(search["origin"], 512);
    const workspace = text(search["workspace"], 128);
    return {
      ...(origin === undefined ? {} : { origin }),
      ...(workspace === undefined ? {} : { workspace }),
    };
  },
  component: HostedRoute,
});

function HostedRoute() {
  return <HostedPanePage search={Route.useSearch()} />;
}
