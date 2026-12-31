import type { Autonomy } from "@gram/contracts";
import { ShieldAlert, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { usePersonMerges } from "@/embed/store";
import { Expand } from "@/motion";

import { Field, LONG_COPY, OptionGroup } from "./fields";
import {
  autonomyLevel,
  autonomyLevels,
  autonomyNeedsConfirm,
  gateNote,
} from "./workspace-settings-model";

/**
 * How far this workspace's agents go unasked, each level with its consequence on its card and the
 * selected one's rest on the label's hover. Stepping up to Full is
 * confirmed in place first, since nothing asks after it.
 */
export function AutonomyField({
  value,
  disabled,
  error,
  onChange,
}: {
  /** The level the workspace is at, which a refused change leaves as it was. */
  value: Autonomy;
  disabled: boolean;
  /** Why the last change was refused, in the server's words. */
  error: string | undefined;
  onChange: (autonomy: Autonomy) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const personMerges = usePersonMerges();
  const level = autonomyLevel(value, personMerges);
  const full = autonomyLevel("full", personMerges);
  const note = gateNote(value);
  return (
    <Field
      label="Pushes and merges"
      description="What may leave your machine without asking you."
      learnMore={
        <>
          <p>{level.detail}</p>
          {note !== undefined && <p>{note.detail}</p>}
        </>
      }
      keywords={[
        "supervised",
        "publish",
        "full",
        "push",
        "merge",
        "pull request",
        "gate",
        "permissions",
      ]}
    >
      <div data-testid="autonomy" data-value={value} className="flex flex-col gap-2">
        <OptionGroup
          label="Pushes and merges"
          options={autonomyLevels(personMerges)}
          value={value}
          disabled={disabled}
          onChange={(next) => {
            if (autonomyNeedsConfirm(value, next)) {
              setConfirming(true);
              return;
            }
            setConfirming(false);
            onChange(next);
          }}
        />
        <Expand open={confirming}>
          {confirming && (
            <div
              role="alertdialog"
              aria-label="Allow pushes and merges without asking?"
              data-testid="autonomy-confirm"
              className="flex flex-col gap-2 rounded-md border border-warning/50 p-2.5 text-meta"
            >
              <p {...{ [LONG_COPY]: "consent" }} className="flex items-start gap-1.5">
                <TriangleAlert aria-hidden className="mt-px size-icon-row shrink-0 text-warning" />
                <span>
                  <span className="font-medium">Allow pushes and merges without asking?</span>{" "}
                  {full.description} {full.detail}
                </span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setConfirming(false);
                    onChange("full");
                  }}
                >
                  Allow them
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                  Keep {level.label}
                </Button>
              </div>
            </div>
          )}
        </Expand>
        {error !== undefined && (
          <p
            role="alert"
            data-testid="autonomy-error"
            className="flex items-start gap-1.5 text-meta whitespace-pre-wrap text-destructive"
          >
            <TriangleAlert aria-hidden className="mt-px size-icon-row shrink-0" />
            <span>{error}</span>
          </p>
        )}
        {note !== undefined && (
          <p
            data-testid="orchestration-gate-warning"
            className="flex items-start gap-1.5 text-meta text-muted-foreground"
          >
            <ShieldAlert aria-hidden className="mt-px size-icon-row shrink-0 text-warning" />
            <span>{note.line}</span>
          </p>
        )}
      </div>
    </Field>
  );
}
