import { useMemo } from "react";

import { CompanionPresence } from "./companion-avatar";
import {
  hostedEndings,
  hostedMood,
  hostedNeeds,
  hostedThread,
  hostedTool,
  hostedWorking,
  type HostedPick,
  type HostedSource,
} from "./companion-hosted";
import { HostedPanel } from "./companion-hosted-panel";
import { useHostedCompanion } from "./companion-hosted-store";
import { useSkinCalled } from "./skin-store";

/** The companion a hosted server keeps for the person, as this computer's companion. */
export function HostedCompanion({ pick, windowed }: { pick: HostedPick; windowed: boolean }) {
  const seen = useHostedCompanion(pick);
  const threadId = hostedThread(pick);
  const needs = useMemo(() => hostedNeeds(seen, pick), [seen, pick]);
  const endings = useMemo(() => hostedEndings(seen, pick), [seen, pick]);
  const reply = seen.messages.findLast((message) => message.role === "assistant");
  const figure = useSkinCalled(seen.view?.figure);
  const source: HostedSource = {
    threadId,
    skin: figure,
    loaded: seen.view !== undefined,
    reply: reply === undefined ? undefined : { id: reply.id, threadId, text: reply.text },
  };
  return (
    <CompanionPresence
      threadId={undefined}
      hosted={source}
      state={hostedMood(seen)}
      asks={needs.length > 0}
      busy={hostedTool(seen)}
      needs={needs}
      tasks={endings}
      settled={!hostedWorking(seen)}
      windowed={windowed}
      panel={<HostedPanel pick={pick} seen={seen} />}
    />
  );
}
