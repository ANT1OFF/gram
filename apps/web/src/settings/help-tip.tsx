import { Info } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * More about a setting than its one line of description says, behind a small ⓘ after its name: the
 * words show on hover, focus or a tap. The icon is a tab stop and the words describe it for a screen
 * reader. Without help, nothing shows.
 */
export function HelpTip({ label, help }: { label: string; help: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (help === undefined || help === null || help === "" || help === false) return null;
  return (
    <>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          closeOnClick={false}
          onClick={() => setOpen(true)}
          render={
            <span
              tabIndex={0}
              role="img"
              aria-label="More info"
              aria-describedby={id}
              data-help-for={label}
              data-testid="setting-help"
              className="relative inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-subtle outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 phone:before:absolute phone:before:-inset-3.5"
            />
          }
        >
          <Info aria-hidden className="size-icon-row" />
        </TooltipTrigger>
        <TooltipContent className="max-w-80 flex-col items-start gap-1 text-start font-normal [&_p]:m-0">
          {help}
        </TooltipContent>
      </Tooltip>
      {typeof help === "string" ? (
        <span id={id} className="hidden" data-long-copy="help">
          {help}
        </span>
      ) : (
        <div id={id} className="hidden" data-long-copy="help">
          {help}
        </div>
      )}
    </>
  );
}

/**
 * A setting's or a group's one line of description, shown under its name: a row's second line
 * (`text-meta`) in the description colour, so the name leads and what it does reads as secondary,
 * no wider than a line of prose.
 */
export function SettingDescription({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      data-setting-description=""
      className="max-w-(--description-measure) text-meta text-pretty text-description"
    >
      {children}
    </p>
  );
}
