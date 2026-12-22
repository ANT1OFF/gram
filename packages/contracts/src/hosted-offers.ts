import type { HostedDiscovery } from "./device.ts";

/** Whether the server runs work sent from this machine: it names all four calls for it. */
export const runsSentWork = (discovery: HostedDiscovery): boolean =>
  discovery.thread_start_endpoint !== undefined &&
  discovery.thread_wait_endpoint !== undefined &&
  discovery.thread_message_endpoint !== undefined &&
  discovery.thread_stop_endpoint !== undefined;

/** Whether the server starts machines for this machine's workers: it names both addresses. */
export const startsWorkerMachines = (discovery: HostedDiscovery): boolean =>
  discovery.worker_machines_endpoint !== undefined &&
  discovery.worker_machine_connect !== undefined;

/** Whether the server starts the person's own machine from here: it names both calls for it. */
export const startsMachines = (discovery: HostedDiscovery): boolean =>
  discovery.machine_status_endpoint !== undefined && discovery.machine_start_endpoint !== undefined;

/** Whether the server keeps a companion this machine can open: it names all three calls for it. */
export const keepsCompanion = (discovery: HostedDiscovery): boolean =>
  discovery.companion_endpoint !== undefined &&
  discovery.companion_conversation_endpoint !== undefined &&
  discovery.companion_message_endpoint !== undefined;
