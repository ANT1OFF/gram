import type { PlainApproval } from "@gram/contracts";

import { HighlightedCommand } from "@/components/ai-elements/code-block";

import type { WholeRequest } from "./plain-request";

/** What to know before saying yes, under the sentence that says what a yes does. */
export function ApprovalCautions({
  marks,
  caution,
}: {
  marks?: PlainApproval["marks"] | undefined;
  caution?: string | undefined;
}) {
  if (!marks?.length && caution === undefined) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-testid="approval-cautions">
      {marks !== undefined && marks.length > 0 && (
        <p className="flex flex-wrap gap-x-1.5 text-meta font-medium">
          {marks.map((mark, at) => (
            <span key={mark}>
              {at > 0 && <span aria-hidden>· </span>}
              <span data-testid="approval-mark">{mark}</span>
            </span>
          ))}
        </p>
      )}
      {caution !== undefined && (
        <p data-testid="approval-caution" className="text-meta break-words text-warning">
          {caution}
        </p>
      )}
    </div>
  );
}

/** The request as it was sent, behind "Show the full command". */
export function WholeRequestBody({ whole }: { whole: WholeRequest }) {
  return (
    <div className="mt-1 flex flex-col gap-2 text-meta">
      {whole.subject !== undefined && (
        <pre
          data-testid="approval-subject"
          className="max-h-80 overflow-auto rounded-(--radius-sm) bg-muted/50 p-2 font-mono text-meta break-words whitespace-pre-wrap"
        >
          {whole.isCommand ? <HighlightedCommand code={whole.subject} /> : whole.subject}
        </pre>
      )}
      <dl
        data-testid="approval-fields"
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5"
      >
        {whole.fields.map((field) => (
          <div key={field.label} className="contents">
            <dt className="text-muted-foreground">{field.label}</dt>
            <dd className="max-h-80 overflow-y-auto font-mono break-words whitespace-pre-wrap">
              {field.value}
            </dd>
          </div>
        ))}
      </dl>
      {whole.reason !== undefined && (
        <p className="break-words text-muted-foreground">{whole.reason}</p>
      )}
    </div>
  );
}
