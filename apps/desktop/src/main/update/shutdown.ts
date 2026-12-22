import type { UpdateEssential, UpdateTeardown } from "@gram/contracts";
import type { NamedSession, ServerHost, StopOutcome, UpdateStopReport } from "../server-host.ts";

const ESSENTIAL_FAILURE: Readonly<Record<UpdateEssential, string>> = {
  sessions: "Agent sessions did not stop and save their state in time.",
  agents:
    "An agent process (a Claude Code session or the Codex app-server) did not exit cleanly when stopped.",
  database: "The database could not be closed or sealed with nothing writing to it.",
};

const howItEnded = ({ how, code }: NamedSession): string => {
  switch (how) {
    case "midTurn":
      return "was still in a turn when it was stopped";
    case "signalled":
      return "was cut off before it closed by itself";
    case "code":
      return code === undefined ? "exited with an error" : `exited with an error (code ${code})`;
    case "running":
      return "didn't close in time";
  }
};

/**
 * A refused update stop, carrying what the receipt records of it. Its message is for the log;
 * `shown` is what the user reads instead of the receipt's reason when a session is to blame, and
 * may hold its thread's title.
 */
export class UpdateTeardownRefused extends Error {
  readonly teardown: Extract<UpdateTeardown, { path: "refused" }>;
  readonly shown: string | undefined;
  constructor(
    message: string,
    teardown: Extract<UpdateTeardown, { path: "refused" }>,
    session?: NamedSession,
  ) {
    super(message);
    this.teardown = teardown;
    this.shown =
      session === undefined
        ? undefined
        : `${session.title === undefined ? "a Claude Code session" : `the Claude Code session in “${session.title}”`} ${howItEnded(session)}`;
  }
}

const loggedReason = (session: NamedSession): string =>
  `The Claude Code session of ${session.threadId === undefined ? "an unknown thread" : `thread ${session.threadId}`} ${howItEnded(session)}${
    session.how !== "code" && session.code !== undefined ? ` (exit code ${session.code})` : ""
  }.`;

const refusal = (
  outcome: StopOutcome,
  report: UpdateStopReport | undefined,
): { readonly reason: string; readonly teardown: Extract<UpdateTeardown, { path: "refused" }> } => {
  if (report?.failed !== undefined)
    return {
      reason:
        report.session === undefined
          ? ESSENTIAL_FAILURE[report.failed]
          : loggedReason(report.session),
      teardown: { path: "refused", reason: report.failed },
    };
  switch (outcome) {
    case "survived":
      return {
        reason: "A process of the old server survived its kill.",
        teardown: { path: "refused", reason: "survivor" },
      };
    case "unverified":
      return {
        reason: "The old server's processes could not be confirmed gone after its kill.",
        teardown: { path: "refused", reason: "unverified" },
      };
    default:
      return {
        reason:
          outcome === "failed"
            ? "The server exited unsuccessfully."
            : outcome === "unconfirmed"
              ? "Completed server teardown was not confirmed."
              : outcome === "forced"
                ? "Server cleanup required forced termination."
                : "The server is still running after cleanup.",
        teardown: { path: "refused", reason: "teardown" },
      };
  }
};

/**
 * Refuses replacement unless the owned server proves its whole teardown completed (`clean`), or its
 * essentials attested and its whole remaining tree killed with nothing left (`forced`); `stopped`
 * hears which, for the log and the receipt.
 */
export async function stopForUpdate(
  server: Pick<ServerHost, "stop" | "updateStop">,
  stopped: (teardown: UpdateTeardown) => void = () => {},
): Promise<void> {
  const outcome = await server.stop("update");
  const report = server.updateStop();
  if (outcome === "exited") return stopped({ path: "clean" });
  if (outcome === "essentials")
    return stopped({
      path: "forced",
      killed: report?.killed?.under ?? 0,
      names: report?.killed?.names ?? [],
      waitingOn: report?.waitingOn ?? {},
    });
  const { reason, teardown } = refusal(outcome, report);
  throw new UpdateTeardownRefused(
    `Update cancelled before app replacement. ${reason} Gram remains on the running version. Check shutdown diagnostics before retrying.`,
    teardown,
    report?.session,
  );
}
