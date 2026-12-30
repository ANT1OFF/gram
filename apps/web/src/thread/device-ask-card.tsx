import { revealHidden, type ApprovalRequest, type ThreadId } from "@gram/contracts";
import { SquareTerminal } from "lucide-react";

import { HighlightedCommand } from "@/components/ai-elements/code-block";
import { Button } from "@/components/ui/button";
import { DeviceAskPlace } from "@/desktop/device-ask-place";
import { useWaitsOnAnother } from "@/embed/store";

import { CardShell } from "./request-cards";
import { useRespond } from "./use-respond";

type OnDevice = NonNullable<ApprovalRequest["onDevice"]>;

const field = (request: ApprovalRequest, name: string) => {
  const value = request.input[name];
  return typeof value === "string" ? revealHidden(value) : undefined;
};

/**
 * An approval that only the person's own computer can allow. In that computer's app the card is an
 * empty place, which the app draws the ask over; anywhere else it says what is asked, as the server
 * has it, where it is allowed, and takes a no.
 */
export default function DeviceAskCard({
  threadId,
  request,
  onDevice,
  small,
}: {
  threadId: ThreadId;
  request: ApprovalRequest;
  onDevice: OnDevice;
  /** Drawn small, where no place fits. */
  small: boolean;
}) {
  const anothers = useWaitsOnAnother(onDevice.person);
  const elsewhere = (
    <AskedElsewhere threadId={threadId} request={request} onDevice={onDevice} anothers={anothers} />
  );
  if (!onDevice.place || small || anothers) return elsewhere;
  return (
    <DeviceAskPlace
      requestId={onDevice.requestId}
      machine={onDevice.machine}
      elsewhere={elsewhere}
      attributes={{ "data-testid": "approval-card", "data-request-id": request.id }}
    />
  );
}

function AskedElsewhere({
  threadId,
  request,
  onDevice,
  anothers,
}: {
  threadId: ThreadId;
  request: ApprovalRequest;
  onDevice: OnDevice;
  anothers: boolean;
}) {
  const { respond, pending, refused } = useRespond(threadId, request);
  const { machine, name } = onDevice;
  const which = name === undefined ? machine : `${machine} “${name}”`;
  const command = field(request, "command");
  const target = field(request, "path") ?? field(request, "apps");
  const facts = [
    ["In folder", field(request, "folder")],
    ["The agent says", request.description && `“${revealHidden(request.description)}”`],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));
  return (
    <CardShell
      testId="approval-card"
      requestId={request.id}
      icon={<SquareTerminal aria-hidden className="size-icon-row text-status-needs-mark" />}
      title={anothers ? `Another person's ${machine} is asking` : `Your ${which} is asking`}
      footer={
        anothers ? undefined : (
          <Button
            size="sm"
            variant="outline"
            data-testid="approval-deny"
            disabled={pending}
            onClick={() => void respond({ kind: "approval", decision: "deny", scope: "once" })}
          >
            {command === undefined ? "Don't allow" : "Don't run"}
          </Button>
        )
      }
    >
      <p>{request.displayName}</p>
      {(command ?? target) !== undefined && (
        <pre
          data-testid="approval-subject"
          className="mt-1 max-h-80 overflow-auto rounded-(--radius-sm) bg-muted/50 p-2 font-mono text-meta break-words whitespace-pre-wrap"
        >
          {command === undefined ? target : <HighlightedCommand code={command} />}
        </pre>
      )}
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-meta">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      <p data-testid="device-ask-where" className="mt-2 text-meta text-muted-foreground">
        {anothers ? "Only the person whose computer it is can answer." : request.allowWithheld}
      </p>
      {refused !== undefined && (
        <p role="alert" className="mt-2 text-meta text-destructive">
          {refused}
        </p>
      )}
    </CardShell>
  );
}
