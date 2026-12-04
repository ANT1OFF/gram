import type { HostId } from "@gram/contracts";
import type { MachineComputeIncident } from "@gram/contracts/host";
import type { HostConnection } from "./protocol.ts";

const COMPUTE_INCIDENT_CORRELATION_WINDOW_MS = 90_000;

/** Matches a provider incident timestamp on either side of the connection loss. */
export const makeComputeIncidents = (now: () => number) => {
  const departures = new Map<
    HostId,
    {
      readonly connection: HostConnection;
      readonly since: number;
      readonly at: number;
      incident?: MachineComputeIncident;
    }
  >();
  return {
    lost: (id: HostId, connection: HostConnection, since: number) =>
      departures.set(id, { connection, since, at: now() }),
    forget: (id: HostId) => departures.delete(id),
    said: (id: HostId, incident: MachineComputeIncident, onlineSince?: number) => {
      const loss = departures.get(id);
      if (
        loss === undefined ||
        incident.at < loss.since ||
        Math.abs(incident.at - loss.at) > COMPUTE_INCIDENT_CORRELATION_WINDOW_MS ||
        incident.at > now() ||
        (onlineSince !== undefined && incident.at >= onlineSince) ||
        (loss.incident !== undefined && incident.at <= loss.incident.at)
      )
        return;
      loss.incident = incident;
    },
    of: (id: HostId, connection: HostConnection) => {
      const loss = departures.get(id);
      return loss?.connection === connection ? loss.incident : undefined;
    },
  };
};
