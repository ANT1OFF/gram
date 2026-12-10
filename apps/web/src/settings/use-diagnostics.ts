import { featureAvailable, type Diagnostics, type RuntimeFeatureId } from "@gram/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { useApi } from "@/api/context";

/** `app.diagnostics`, fetched once per session and shared by the settings sections. */
export function useDiagnostics(
  options: { readonly enabled?: boolean } = {},
): UseQueryResult<Diagnostics> {
  const api = useApi();
  return useQuery({
    queryKey: ["app.diagnostics"],
    queryFn: () => api.diagnostics(),
    staleTime: Number.POSITIVE_INFINITY,
    enabled: options.enabled ?? true,
  });
}

/**
 * Whether this window shows agents' pages from the server's own browser: there is no shell to draw
 * a page here (a browser tab), and the server runs a browser for its agents.
 */
export function useServerBrowser(): boolean {
  const shell = typeof window === "undefined" ? null : (window.gram ?? window.gramMock?.shell);
  const { data } = useDiagnostics({ enabled: shell?.preview === undefined });
  return shell?.preview === undefined && data?.serverBrowser === true;
}

/** Local feature policy plus bridge availability, including plain-browser restrictions. */
export function useFeature(id: RuntimeFeatureId, _options: { readonly settled?: boolean } = {}) {
  const where = {
    shell: typeof window === "undefined" ? null : (window.gram ?? window.gramMock?.shell ?? null),
  };
  return featureAvailable(id, where);
}
