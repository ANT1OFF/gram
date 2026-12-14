import type { PrStatus, ReviewRequests } from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { listen, useExternalSync, useSubscription } from "@/lib/effects";
import { sleep } from "@/lib/sleep";
import { useServerSettings } from "@/settings-sync/store";
import { useThreadsStore } from "@/stores/threads";

import {
  botReviewedRepos,
  suggestedBotRepos,
  useReviewRequestFilters,
  withBotRepo,
} from "./review-request-filters";

const theNextScheduledPollTriesAgain = (): void => {};

const reviewRequestsQuery = (api: Api) => ({
  queryKey: ["reviewRequests"],
  queryFn: () => api.listReviewRequests(),
  retry: false,
});

/** Open PRs requesting the user's review; refetched when the server says the list changed. */
export function useReviewRequests() {
  return useQuery(reviewRequestsQuery(useApi()));
}

/** Mount once: asks the server to poll again when the window regains focus (it throttles). */
export function useRefreshReviewRequestsOnFocus() {
  const api = useApi();
  useSubscription(() => {
    const refresh = () => {
      api.refreshReviewRequests().catch(theNextScheduledPollTriesAgain);
    };
    return listen(window, "focus", refresh);
  }, [api]);
}

type ThreadsById = ReturnType<typeof useThreadsStore.getState>["byId"];

const threadPrs = (byId: ThreadsById): PrStatus[] =>
  Object.values(byId).flatMap((summary) => [
    ...(summary.git?.pr === undefined ? [] : [summary.git.pr]),
    ...(summary.git?.extraPrs ?? []),
  ]);

/** The repositories to suggest for the review-bot list from the current threads and requests. */
export function currentBotRepoSuggestions(requests: ReviewRequests | undefined): string[] {
  const prRepos = botReviewedRepos(threadPrs(useThreadsStore.getState().byId));
  return suggestedBotRepos(requests?.requests ?? [], prRepos);
}

/** The repositories to suggest for the review-bot list, kept current as reviews land. */
export function useBotRepoSuggestions(): string[] {
  const { data } = useReviewRequests();
  const prRepos = useThreadsStore((s) => botReviewedRepos(threadPrs(s.byId)).join("\n"));
  return useMemo(
    () => suggestedBotRepos(data?.requests ?? [], prRepos === "" ? [] : prRepos.split("\n")),
    [data, prRepos],
  );
}

const SEED_RETRY_MS = 5 * 60_000;

/**
 * Mount once: fills in the review-bot list while "Wait for review bot" is on and the list has
 * never been set, as for someone who turned it on before the list existed, so the repositories a
 * bot reviews keep holding and the rest notify. Until then every repository holds, so it waits for
 * the threads' PR badges and a poll of its own that succeeds rather than save a list missing what
 * they would add, and tries again later when the poll or the save fails. A badge arrives on its own
 * after the snapshot, so for the rest of the session a bot seen on one of the user's PRs adds its
 * repository too, unless the list has had it before: one the user took off stays off.
 */
export function useSeedReviewBotRepos() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { apply } = useReviewRequestFilters();
  const unseeded = useServerSettings(
    (s) =>
      s.settings?.notifications.reviewRequestsAwaitBot === true &&
      s.settings.notifications.reviewBotRepos === undefined,
  );
  const threadsReady = useThreadsStore((s) => s.ready);
  const prRepos = useThreadsStore((s) => botReviewedRepos(threadPrs(s.byId)).join("\n"));
  const offered = useRef<Set<string>>(undefined);
  const adding = useRef<Promise<unknown>>(Promise.resolve());
  useExternalSync(() => {
    if (!unseeded || !threadsReady) return;
    let cancelled = false;
    const later = () => {
      void sleep(SEED_RETRY_MS).then(() => {
        if (!cancelled) run();
      });
    };
    const fresh = () => queryClient.fetchQuery({ ...reviewRequestsQuery(api), staleTime: 0 });
    const seed = async () => {
      const before = (await fresh()).checkedAt;
      await api.refreshReviewRequests({ force: true });
      const requests = await fresh();
      if (cancelled) return;
      if (requests.checkedAt === undefined || requests.checkedAt === before) return later();
      const reviewBotRepos = currentBotRepoSuggestions(requests);
      offered.current = new Set(reviewBotRepos.map((repo) => repo.toLowerCase()));
      const save = adding.current.then(() => apply({ reviewBotRepos }));
      adding.current = save.catch(() => {});
      try {
        await save;
      } catch (error) {
        offered.current = undefined;
        throw error;
      }
    };
    function run() {
      seed().catch((error: unknown) => {
        console.error("review requests: seed bot repos", error);
        later();
      });
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [unseeded, threadsReady, api, queryClient, apply]);
  useExternalSync(() => {
    const seen = offered.current;
    if (seen === undefined || prRepos === "") return;
    const late = prRepos.split("\n").filter((repo) => !seen.has(repo.toLowerCase()));
    if (late.length === 0) return;
    for (const repo of late) seen.add(repo.toLowerCase());
    adding.current = adding.current
      .then(async () => {
        const listed = useServerSettings.getState().settings?.notifications.reviewBotRepos;
        if (listed !== undefined)
          await apply({ reviewBotRepos: late.reduce(withBotRepo, [...listed]) });
      })
      .catch((error: unknown) => {
        console.error("review requests: add late bot repos", error);
        for (const repo of late) seen.delete(repo.toLowerCase());
      });
  }, [prRepos, apply]);
}
