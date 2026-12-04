import type { SharedMcpServerState } from "@gram/contracts";
import { useQuery, type QueryClient } from "@tanstack/react-query";

import { SHARED_KEY } from "./shared-servers-model";

type NotRevoked = NonNullable<SharedMcpServerState["notRevoked"]>;

const NOT_REVOKED_KEY = ["connectors-shared-not-revoked"] as const;

const NONE: NotRevoked = [];

/**
 * Keeps a state a shared-list call answered: the list itself, and each server it signed out of
 * whose sign-in service didn't confirm revocation, kept for this window until the person dismisses
 * it or signs in to that server again.
 */
export const keepSharedState = (queryClient: QueryClient, state: SharedMcpServerState): void => {
  queryClient.setQueryData(SHARED_KEY, state);
  const told = state.notRevoked ?? [];
  if (told.length === 0) return;
  queryClient.setQueryData<NotRevoked>(NOT_REVOKED_KEY, (before = NONE) => [
    ...before.filter((each) => !told.some((now) => now.name === each.name)),
    ...told,
  ]);
};

/** Forgets what was said about `name`'s revocation. */
export const forgetNotRevoked = (queryClient: QueryClient, name: string): void => {
  queryClient.setQueryData<NotRevoked>(NOT_REVOKED_KEY, (before = NONE) =>
    before.filter((each) => each.name !== name),
  );
};

/** The servers whose sign-in service didn't confirm it revoked Gram's access, as kept so far. */
export const useNotRevoked = (): NotRevoked =>
  useQuery({
    queryKey: NOT_REVOKED_KEY,
    queryFn: () => NONE,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  }).data ?? NONE;
