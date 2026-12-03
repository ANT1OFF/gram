import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/thread/dialog-shell";

import { phoneAccess, PhoneAccessError } from "./phone-access-api";
import { PHONE_ACCESS_KEY, TailscaleChecklist } from "./phone-access-page";

/**
 * Add a machine's first step while this one isn't reachable over Tailscale: what it needs, and
 * the button that turns access over Tailscale on; `onReady` once it is.
 */
export function TailscaleStep({ onReady }: { onReady: () => void }) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: PHONE_ACCESS_KEY,
    queryFn: phoneAccess.status,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const tailscale = status.data?.tailscale;
  const enable = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const next = await phoneAccess.enable();
      queryClient.setQueryData(PHONE_ACCESS_KEY, next);
      if (next.origin === undefined)
        setError(next.problem ?? "Access over Tailscale didn't start.");
      else onReady();
    } catch (e) {
      setError(e instanceof PhoneAccessError ? e.message : "Couldn't reach Gram's server");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {tailscale !== undefined && tailscale.state !== "ready" ? (
        <TailscaleChecklist
          state={tailscale}
          checking={status.isFetching}
          onCheck={() => void status.refetch()}
        />
      ) : (
        <Alert>
          <CircleAlert aria-hidden />
          <AlertDescription>
            Other machines reach this one over your tailnet, at the same address phone access uses.
            Turn on access over Tailscale to add one; you can turn it off again in Phone access.
          </AlertDescription>
        </Alert>
      )}
      {(error !== undefined || status.isError) && (
        <p role="alert" className="text-meta text-destructive">
          {error ?? "Couldn't read Tailscale's state."}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Dialog.Close render={<Button type="button" variant="ghost" size="sm" />}>
          Close
        </Dialog.Close>
        {tailscale?.state === "ready" && (
          <Button size="sm" pending={busy} pendingLabel="Turning on…" onClick={() => void enable()}>
            Turn on access over Tailscale
          </Button>
        )}
      </div>
    </>
  );
}
