import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useApi } from "@/api/context";
import { Switch } from "@/components/ui/switch";
import { OptionGroup } from "@/settings/fields";
import { useAvailableModels } from "@/settings/model-slots";
import { recommendedSummary } from "@/settings/recommended-setup-model";
import { useServerSettings } from "@/settings-sync/store";

type Answer = "stop" | "keep";

const OPTIONS = [
  {
    value: "stop",
    label: "Stop them",
    description: "Agents stop when you quit Gram. Nothing is installed.",
  },
  {
    value: "keep",
    label: "Keep them running",
    description:
      "Installs a service of yours that runs agents after you quit, using your subscription.",
  },
] as const;

/**
 * The first run's question whether agents keep running after Gram quits
 * (`agents.keepRunningAfterQuit`), answered No unless changed. It is asked only where this machine
 * can keep them (the kept host is available) and only while no answer is stored, so a first run
 * that recorded one, or an install that chose in Settings, is never asked again. `answer` is the
 * patch the welcome saves as it is left, `undefined` when nothing was asked.
 */
export function useKeepRunningAsk() {
  const api = useApi();
  const unanswered = useServerSettings(
    (s) => s.settings !== undefined && s.settings.agents.keepRunningAfterQuit === undefined,
  );
  const kept = useQuery({
    queryKey: ["keptHost"],
    queryFn: () => api.keptHost(),
    enabled: unanswered,
  });
  const [answer, setAnswer] = useState<Answer>("stop");
  const asked = unanswered && kept.data?.available === true;
  return {
    asked,
    answer,
    setAnswer,
    patch: asked ? { keepRunningAfterQuit: answer === "keep" } : undefined,
  };
}

/** The question as a row of the welcome, beside the Recommended setup. */
export function KeepRunningWelcome({
  answer,
  onAnswer,
}: {
  answer: Answer;
  onAnswer: (answer: Answer) => void;
}) {
  return (
    <div
      data-testid="welcome-keep-running"
      className="flex flex-col gap-2 rounded-lg border border-edge px-4 py-3"
    >
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">When you quit Gram</span>
        <span className="text-meta text-muted-foreground">
          Agents can stop, or carry on working and spending your subscription while Gram is closed.
          Change it any time in Settings.
        </span>
      </span>
      <OptionGroup
        label="When you quit Gram"
        options={OPTIONS}
        value={answer}
        onChange={onAnswer}
      />
    </div>
  );
}

/** The Recommended setup as a row of the welcome: on unless switched off here. */
export function RecommendedSetupWelcome({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const available = useAvailableModels(on);
  const summary = recommendedSummary(available);
  const titleId = useId();
  return (
    <div
      data-testid="welcome-recommended"
      className="flex items-center gap-4 rounded-lg border border-edge px-4 py-3"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={titleId} className="font-medium">
          Recommended setup
        </span>
        <span className="text-meta text-muted-foreground">
          {on && summary !== undefined ? summary : "Gram picks a model for each kind of work."}{" "}
          Change it any time in Settings.
        </span>
      </span>
      <Switch
        data-testid="welcome-recommended-switch"
        aria-labelledby={titleId}
        checked={on}
        onCheckedChange={onChange}
      />
    </div>
  );
}
