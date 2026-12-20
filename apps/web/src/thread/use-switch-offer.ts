import {
  autonomyOf,
  FULL_ONLY_ORCHESTRATORS,
  fullOnlyOrchestrator,
  type AgentKind,
  type AgentModel,
  type ThreadId,
} from "@gram/contracts";
import { useQueries } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { useServes } from "@/api/use-serves";
import { useModelsQuery } from "@/composer/models";
import { useLaunchChecks } from "@/launch-checks/use-launch-checks";
import { orchestratorsAt, WORKER_AGENTS } from "@/orchestration/admitted";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { useThreadsStore } from "@/stores/threads";

import {
  installed,
  switchOffer,
  switchTargets,
  unlistedReason,
  type SwitchOffer,
} from "./agent-switch-model";

/** One agent the thread can move to, as offered, with the models it lists. */
export interface SwitchTarget {
  readonly offer: Extract<SwitchOffer, { offered: true }>;
  readonly models: readonly AgentModel[] | undefined;
}

/**
 * Every agent this thread can move to ("Continue in Codex…", "Start fresh in Antigravity…"), its
 * menu's first first, and why each is greyed: from the thread's own state, the launch checks'
 * install and sign-in and each agent's model list, never from credentials. An agent the launch checks
 * don't look for is asked for its models, which is how it shows it is installed.
 */
export function useSwitchOffers(threadId: ThreadId): readonly SwitchTarget[] {
  const summary = useThreadsStore((s) => s.byId[threadId]);
  const { checks } = useLaunchChecks();
  const servesFresh = useServes("thread.startFreshOn");
  const thread = summary?.thread;
  const workspace = useWorkspaces().find((each) => each.workspace.id === thread?.workspaceId);
  const autonomy = workspace && autonomyOf(workspace.charter);
  const admitted = thread?.role === "orchestrator" ? orchestratorsAt(autonomy) : WORKER_AGENTS;
  const targets = thread?.model === undefined ? [] : switchTargets(thread, admitted, autonomy);
  const wanted = (agent: AgentKind) =>
    targets.includes(agent) &&
    (agent === "claude" || agent === "codex" ? installed(checks, agent) : true);
  const listings: Readonly<Record<AgentKind, ReturnType<typeof useModelsQuery>>> = {
    claude: useModelsQuery("claude", undefined, wanted("claude")),
    codex: useModelsQuery("codex", undefined, wanted("codex")),
    opencode: useModelsQuery("opencode", undefined, wanted("opencode")),
    grok: useModelsQuery("grok", undefined, wanted("grok")),
    antigravity: useModelsQuery("antigravity", undefined, wanted("antigravity")),
    copilot: useModelsQuery("copilot", undefined, wanted("copilot")),
  };
  const api = useApi();
  const previews = FULL_ONLY_ORCHESTRATORS.flatMap((agent) => {
    const listing = listings[agent];
    const first = listing.isSuccess ? listing.data.models[0] : undefined;
    if (thread?.role !== "orchestrator" || !workspace || !targets.includes(agent) || !first)
      return [];
    return [
      {
        target: { workspaceId: workspace.workspace.id },
        orchestrator: { agent, model: first.id },
      },
    ];
  });
  const admissions = useQueries({
    queries: previews.map((preview) => ({
      queryKey: ["orchestrator-switch-preview", threadId, thread?.model, preview],
      queryFn: () => api.taskPreflight(preview),
      retry: false,
      staleTime: 30_000,
    })),
  });
  if (summary === undefined || thread?.model === undefined) return [];
  return targets.flatMap((to): SwitchTarget[] => {
    if (thread.role === "orchestrator" && fullOnlyOrchestrator(to)) {
      const index = previews.findIndex((p) => p.orchestrator.agent === to);
      const admission = admissions[index];
      if (
        !admission?.isSuccess ||
        admission.data.orchestratorThreadId !== threadId ||
        admission.data.orchestrator.agent !== to ||
        admission.data.orchestrator.model !== previews[index]?.orchestrator.model
      )
        return [];
    }
    const listing = listings[to];
    const models = listing.isError ? undefined : listing.data?.models;
    const offer = switchOffer({
      summary,
      checks,
      to,
      platform: typeof window === "undefined" ? undefined : window.gram?.platform,
      listed: (models?.length ?? 0) > 0,
      unlisted: listing.isError
        ? unlistedReason(to, listing.error)
        : listing.isSuccess
          ? unlistedReason(to, undefined)
          : undefined,
      servesFresh,
    });
    return offer.offered ? [{ offer, models }] : [];
  });
}

/**
 * Whether the move to `to` is offered on this thread, or with no `to` the menu's own one
 * ("Continue in Codex…" or "…in Claude Code…"), and why it's greyed.
 */
export function useSwitchOffer(threadId: ThreadId, to?: AgentKind): SwitchOffer {
  const targets = useSwitchOffers(threadId);
  const found = to === undefined ? targets[0] : targets.find((each) => each.offer.to === to);
  return found?.offer ?? { offered: false };
}
