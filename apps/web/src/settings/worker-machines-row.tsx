import { Shield } from "lucide-react";
import { OptionGroup, SettingRow } from "./fields";

const choices = [
  { value: "shared", label: "Together" },
  { value: "dedicated", label: "One each" },
] as const;

export function WorkerMachinesRow({
  value,
  fixed,
  disabled,
  personal = false,
  onChange,
}: {
  value: "shared" | "dedicated" | "orchestrator";
  fixed: boolean;
  disabled: boolean;
  personal?: boolean;
  onChange: (choice: "shared" | "dedicated") => void;
}) {
  const description = fixed
    ? value === "dedicated"
      ? "Your organisation requires a separate machine for each worker."
      : "Your organisation sets the default to Together."
    : value === "orchestrator"
      ? "Workers still use the orchestrator’s machine until you choose."
      : value === "shared"
        ? "Workers share setup and can read each other’s files."
        : "Each worker starts on a separate machine with its own setup.";
  return (
    <SettingRow
      label="Worker machines"
      description={description}
      keywords={["hosted", "machine", "sandbox", "shared", "packing", "workers"]}
      learnMore={
        <>
          {personal && <p>This default applies to workspaces without a saved choice.</p>}
          {(!fixed || value === "shared") && (
            <p>
              Together, your workers share installed tools and use separate folders. Heavy checks
              normally take turns.
            </p>
          )}
          {(!fixed || value === "shared") && (
            <p>
              The orchestrator starts another machine when the first is full or a task needs its
              own.
            </p>
          )}
          {(!fixed || value === "dedicated") && (
            <p>
              With One each, workers start on separate machines. Each machine needs its own setup.
            </p>
          )}
        </>
      }
    >
      {fixed ? (
        <span className="flex items-center gap-1.5 pe-1 text-body font-medium">
          <Shield aria-hidden className="size-4 text-muted-foreground" />
          {value === "dedicated" ? "One each" : "Together"}
        </span>
      ) : (
        <OptionGroup
          label="Worker machines"
          value={value === "orchestrator" ? undefined : value}
          options={choices}
          disabled={disabled}
          onChange={onChange}
        />
      )}
    </SettingRow>
  );
}
