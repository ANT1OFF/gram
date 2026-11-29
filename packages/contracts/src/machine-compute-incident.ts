import { fieldsOf } from "./untyped-fields.ts";

/** Provider-observed loss of a machine's compute. The generation is the run that was lost. */
export type MachineComputeIncident = {
  readonly at: number;
  readonly generation: number;
} & (
  | { readonly kind: "oom-killed" }
  | { readonly kind: "evicted"; readonly resource?: "memory" | "ephemeral-storage" | "pid" }
);

/** Only the structured reason crosses the bridge. Provider messages and component names stay there. */
export const parseComputeIncident = (value: unknown): MachineComputeIncident | undefined => {
  const fields = fieldsOf(value);
  const generation = fields.get("generation");
  const time = fields.get("at");
  const at =
    typeof time === "number"
      ? time
      : typeof time === "string" && time.length <= 40 && /^\d{4}-/.test(time)
        ? Date.parse(time)
        : 0;
  if (
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    !Number.isSafeInteger(at) ||
    at < 1
  )
    return undefined;
  switch (fields.get("kind")) {
    case "oom-killed":
      return { kind: "oom-killed", at, generation };
    case "evicted": {
      const resource = fields.get("resource");
      return {
        kind: "evicted",
        at,
        generation,
        ...(resource === "memory" || resource === "ephemeral-storage" || resource === "pid"
          ? { resource }
          : {}),
      };
    }
    default:
      return undefined;
  }
};
