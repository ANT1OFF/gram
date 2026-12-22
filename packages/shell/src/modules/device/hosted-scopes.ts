import {
  type HostedDiscovery,
  keepsCompanion,
  runsSentWork,
  startsWorkerMachines,
} from "@gram/contracts";

/** The scopes a device signs in for. Each use gets a token of its own, narrowed from these. */
export const HOSTED_SCOPES = [
  "workspaces",
  "device:register",
  "device:connect",
  "workspaces:import",
  "workspaces:export",
  "threads:start",
  "models",
  "machines:workers",
  "asks:mirror",
  "companion",
  "site:session",
] as const;
export type HostedScope = (typeof HOSTED_SCOPES)[number];

/** Whether the server gives threads that moved there back: it names both calls for it. */
export const givesThreads = (discovery: HostedDiscovery): boolean =>
  discovery.thread_export_endpoint !== undefined && discovery.thread_settle_endpoint !== undefined;

/** The scopes a sign-in asks of a server: each only where its discovery names what it is for. */
export const scopesAskedOf = (discovery: HostedDiscovery): ReadonlyArray<HostedScope> =>
  HOSTED_SCOPES.filter(
    (scope) =>
      (scope !== "workspaces:import" || discovery.thread_import_endpoint !== undefined) &&
      (scope !== "workspaces:export" || givesThreads(discovery)) &&
      (scope !== "threads:start" || runsSentWork(discovery)) &&
      (scope !== "models" || discovery.models_endpoint !== undefined) &&
      (scope !== "machines:workers" || startsWorkerMachines(discovery)) &&
      (scope !== "asks:mirror" || discovery.asks_endpoint !== undefined) &&
      (scope !== "companion" || keepsCompanion(discovery)) &&
      (scope !== "site:session" || discovery.site_session_endpoint !== undefined),
  );
