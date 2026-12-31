import type { SessionRestartData } from "@gram/contracts";
import { RotateCw } from "lucide-react";

import { readableNames } from "@/lib/machine-names";
import { formatStamp } from "@/lib/time";
import { useNow } from "@/lib/use-now";

/**
 * The marker's line: `Session restarted · config reloaded · 14:32`, or `· MCP config changed ·` for
 * a restart Gram made on its own, or `cachyos restarted · continued the turn · 14:32` where a
 * joined machine restarted under the session, or `Moved from cachyos to worker-1 · the same
 * conversation · 14:32` where the thread was moved to another machine, or `New session · the earlier
 * conversation wasn't found · given its recent turns · 14:32`, with the date before the
 * time when it wasn't today (`formatStamp`). `intl` pins the zone, for tests.
 */
export const sessionRestartLabel = (
  restart: SessionRestartData,
  now: number,
  intl: { readonly timeZone?: string } = {},
): string => {
  const at = formatStamp(restart.at, now, intl);
  const relocated = restart.relocated;
  if (relocated !== undefined) {
    const what =
      relocated.session === "carried"
        ? "the same conversation"
        : "a new session, given its recent turns";
    return readableNames(`Moved from ${relocated.from} to ${relocated.to} · ${what} · ${at}`);
  }
  if (restart.retold !== undefined) {
    const what = restart.retold === "branch" ? "Branched here" : "Went back to here";
    return `${what} · a new session, given the turns above · ${at}`;
  }
  const lost = restart.conversationLost;
  if (lost !== undefined) {
    const given = lost === "rebuilt" ? "given its recent turns" : "starts without it";
    return `New session · the earlier conversation wasn't found · ${given} · ${at}`;
  }
  const machine = restart.machineRestart;
  if (machine !== undefined) {
    const what = machine.continued === "turn" ? "continued the turn" : "resumed the session";
    const happened = machine.moved === true ? "moved to a new machine" : "restarted";
    return `${readableNames(machine.machine)} ${happened} · ${what} · ${at}`;
  }
  const why = restart.reason === "mcpConfig" ? "MCP config changed" : "config reloaded";
  return `Session restarted · ${why} · ${at}`;
};

const restartTitle = (restart: SessionRestartData): string =>
  restart.relocated !== undefined
    ? `This thread was moved to ${restart.relocated.to} with its work. ${restart.relocated.session === "carried" ? "Its agent resumed the same conversation there." : "Its agent's own conversation didn't come, so a new session was given the recent turns."}`
    : restart.retold !== undefined
      ? "The agent's own session couldn't be taken up again at this point, so a new one was given the recent turns to read."
      : restart.conversationLost !== undefined
        ? `The agent's own conversation wasn't on the machine this thread opened on, so this is a new session. ${restart.conversationLost === "rebuilt" ? "It was given the recent turns to read." : "It wasn't given the earlier messages."}`
        : restart.machineRestart?.moved === true
          ? `${restart.machineRestart.machine} was replaced while this agent ran there. It came back with the same disk, so Gram resumed the same conversation on it and carried on.`
          : restart.machineRestart !== undefined
            ? `${restart.machineRestart.machine} restarted while this agent ran there, so Gram resumed the same conversation on it and carried on.`
            : restart.reason === "mcpConfig"
              ? "An MCP server or connector this agent uses changed, so its session was restarted on the same conversation once it was idle, to load it."
              : "The agent's session was restarted on the same conversation, and read its settings, MCP servers, connectors, instructions and skills again.";

/** Where the agent session was restarted to reload its config, as a quiet divider like a compaction's. */
export function SessionRestartMarker({ restart }: { restart: SessionRestartData }) {
  const now = useNow(false);
  const label = sessionRestartLabel(restart, now);
  return (
    <div
      role="separator"
      aria-label={label}
      title={readableNames(restartTitle(restart))}
      data-testid="session-restart"
      className="my-3 flex w-full items-center gap-3 text-meta text-muted-foreground"
    >
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
      <span className="flex min-w-0 items-center gap-1.5">
        <RotateCw aria-hidden className="size-icon-row shrink-0" />
        <span className="text-center">{label}</span>
      </span>
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}
