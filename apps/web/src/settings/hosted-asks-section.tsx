import type { HostedDeviceDone, HostedDeviceView } from "@gram/contracts";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkspaces } from "@/orchestration/use-orchestration";

import { GROUP_TITLE } from "./settings-group";

type Bridge = NonNullable<NonNullable<Window["gram"]>["hostedDevice"]>;
type Server = HostedDeviceView["servers"][number];

/**
 * A server's inbox for what waits on the person here: off until they choose one of their
 * workspaces there and which of this computer's workspaces it takes from, and say yes in the
 * dialog the app draws. On, it says which, and Stop ends it at once. Only each item's kind and a
 * screened title go; the page says so before anything is chosen.
 */
export function HostedAsksSection({
  server,
  bridge,
  busy,
  act,
}: {
  server: Server;
  bridge: Bridge;
  busy: boolean;
  act: (run: () => Promise<HostedDeviceDone | void>) => Promise<void>;
}) {
  const local = useWorkspaces();
  const [workspace, setWorkspace] = useState<string>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  if (server.takesAsks !== true || !server.signedIn || bridge.allowAsks === undefined) return null;
  const allowAsks = bridge.allowAsks;
  const chosen = server.asks;
  const there = (id: string) => server.workspaces.find((each) => each.id === id)?.name ?? id;
  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby={`hosted-asks-${server.origin}`}
      data-testid="hosted-asks"
    >
      <h4 id={`hosted-asks-${server.origin}`} className={GROUP_TITLE}>
        What waits on you, in its inbox
      </h4>
      <p className="text-meta text-muted-foreground">
        Sends each approval, question and Waiting on you item as what kind it is and its title, with
        links and anything that looks like a password, token or key taken out. Never its text, a
        draft, a link, a command or a thread&apos;s messages. You answer them here.
      </p>
      {chosen !== undefined ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="hosted-asks-on">
          <p className="flex-1 text-body">
            {`From ${chosen.local.map((each) => each.name).join(", ")} to ${there(chosen.workspaceId)}.`}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void act(() => bridge.stopAsks?.(server.origin) ?? Promise.resolve())}
          >
            Stop sending
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2" data-testid="hosted-asks-off">
          <p className="text-body">Off: nothing is sent.</p>
          <Select
            value={workspace ?? null}
            items={server.workspaces.map((each) => ({ value: each.id, label: each.name }))}
            onValueChange={(value) => setWorkspace(value ?? undefined)}
          >
            <SelectTrigger aria-label="Its workspace there">
              <SelectValue placeholder="Choose its workspace there" />
            </SelectTrigger>
            <SelectContent>
              {server.workspaces.map((each) => (
                <SelectItem key={each.id} value={each.id}>
                  {each.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div role="group" aria-label="From these workspaces here" className="flex flex-col gap-1">
            {local.map(({ workspace: each }) => (
              <Checkbox
                key={each.id}
                label={each.name}
                checked={picked.has(each.id)}
                onCheckedChange={(checked) =>
                  setPicked((now) => {
                    const next = new Set(now);
                    if (checked) next.add(each.id);
                    else next.delete(each.id);
                    return next;
                  })
                }
              />
            ))}
          </div>
          <div>
            <Button
              size="sm"
              disabled={busy || workspace === undefined || picked.size === 0}
              onClick={() =>
                void act(() =>
                  allowAsks(
                    server.origin,
                    workspace!,
                    local
                      .filter(({ workspace: each }) => picked.has(each.id))
                      .map(({ workspace: each }) => ({ id: each.id, name: each.name })),
                  ),
                )
              }
            >
              Send them…
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
