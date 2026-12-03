import { gatewayModelUsable, type GatewayProfile } from "@gram/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { WhyDisabled } from "./fields";

/** `count noun`, plural unless one: "3 models". */
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Refetches the gateway profiles and the model lists they feed. */
export function useInvalidateProfiles() {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["profiles"] }),
      queryClient.invalidateQueries({ queryKey: ["models"] }),
    ]);
  };
}

/** A gateway profile's models, with Discover models once its key is set. */
export function Models({ profile }: { profile: GatewayProfile }) {
  const api = useApi();
  const invalidate = useInvalidateProfiles();
  const keySet = profile.keyRef !== "";
  const discover = useMutation({
    mutationFn: () => api.discoverProfileModels(profile.id),
    onSuccess: invalidate,
  });
  const count = profile.models.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-meta text-muted-foreground">{plural(count, "model")}</span>
        <WhyDisabled reason={keySet ? undefined : "Set a key first."}>
          <Button
            size="sm"
            variant="outline"
            disabled={!keySet}
            pending={discover.isPending}
            pendingLabel="Discovering…"
            onClick={() => discover.mutate()}
          >
            Discover models
          </Button>
        </WhyDisabled>
      </div>
      {discover.error && (
        <p role="alert" className="text-reading text-destructive">
          {errorMessage(discover.error)}
        </p>
      )}
      {count > 0 && (
        <ul aria-label={`Models for ${profile.name}`} className="flex flex-wrap gap-1">
          {profile.models.map((model) => {
            const usable = gatewayModelUsable(model);
            return (
              <li key={model.id}>
                <Badge
                  variant="outline"
                  className={cn("font-mono", !usable && "text-muted-foreground line-through")}
                  title={usable ? undefined : NOT_FOR_AGENTS}
                >
                  {model.name}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const NOT_FOR_AGENTS =
  "Not offered to agents: the gateway says it isn't a chat model with tools, or is deprecated or restricted";
