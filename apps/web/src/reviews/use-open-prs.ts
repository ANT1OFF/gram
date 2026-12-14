import { useQuery } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";

import { openPrRows, type OpenPrRow } from "./open-prs-model";

const openPrsQuery = (api: Api) => ({
  queryKey: ["openPrs"],
  queryFn: () => api.listOpenPrs(),
  retry: false,
});

function useOpenPrs() {
  return useQuery(openPrsQuery(useApi()));
}

/**
 * The list's rows, joined to the threads as they are now, so an owner shows the moment a thread
 * binds its PR or a badge says it merged, without waiting for the next poll.
 */
export function useOpenPrRows(): { rows: OpenPrRow[]; checkedAt: number | undefined } {
  const { data } = useOpenPrs();
  const rows = useThreadsStore(useSame((s) => openPrRows(data?.prs ?? [], s.byId)));
  return { rows, checkedAt: data?.checkedAt };
}
