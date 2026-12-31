import type { AppToolError, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { overTotalWords, type WorkerMachineSource } from "../embedding/worker-machines.ts";
import type { MachineSharing } from "../embedding/worker-seats.ts";
import { refusal } from "./rules.ts";
import { repositoriesOfStart } from "./worker-repositories.ts";
import { refusedStart, type SandboxAsk, workersNamedOn } from "./worker-sandbox-plan.ts";

/**
 * Asks a spawn's provider to start a machine by its name, one kept stopped there too, and fails
 * the spawn with what its orchestrator is told when the provider doesn't.
 */
export const startsMachines =
  <E>(
    source: Pick<WorkerMachineSource, "start" | "abandon">,
    ask: {
      readonly caller: ThreadId;
      readonly title: string;
      readonly repositories: SandboxAsk["repositories"];
      readonly picks: Partial<
        Record<"size" | "architecture" | "isolation" | "environment", string>
      >;
      /** Whether the provider keeps seats, so is told how the machine may be shared. */
      readonly keepsSeats: boolean;
      readonly threads: Effect.Effect<ReadonlyArray<Thread>, E>;
      readonly joined: () => Parameters<typeof workersNamedOn>[1];
      readonly fail: (message: string) => AppToolError;
    },
  ) =>
  (name: string, sharing: MachineSharing | undefined) =>
    Effect.gen(function* () {
      const { caller, picks, fail } = ask;
      const started = yield* source
        .start({
          name,
          orchestrator: caller,
          title: ask.title,
          size: picks.size,
          architecture: picks.architecture,
          isolation: picks.isolation,
          environment: picks.environment,
          ...(!ask.keepsSeats || sharing === undefined ? {} : { sharing }),
          ...(yield* repositoriesOfStart(ask.repositories, sharing ?? "shared")),
        })
        .pipe(Effect.onInterrupt(() => source.abandon(name, { unsettled: true })));
      if (started.kind === "refused") return yield* refusedStart(source, name, started, fail);
      if (started.kind === "over-total") {
        const threads = yield* ask.threads;
        return yield* fail(
          refusal(
            "over_total",
            overTotalWords(started, workersNamedOn(threads, ask.joined(), caller)),
          ),
        );
      }
    });
