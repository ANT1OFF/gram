import type { DigestReport, OrchestratorLedger, WorkerReport } from "@gram/contracts";

/** Stored reports as a digest carries them, named after their worker; a worker's no longer listed is left out. */
export const digestReports = (
  records: ReadonlyArray<{ readonly seq: number; readonly report: WorkerReport }>,
  features: OrchestratorLedger["features"],
): ReadonlyArray<DigestReport> => {
  const known = new Map(
    features.flatMap((feature) => feature.workers).map((worker) => [worker.threadId, worker]),
  );
  return records.flatMap(({ report }) => {
    const worker = known.get(report.threadId);
    return worker === undefined
      ? []
      : [{ ...report, title: worker.title, feature: worker.feature }];
  });
};
