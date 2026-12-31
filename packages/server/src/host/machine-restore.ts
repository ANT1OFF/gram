import {
  CheckoutInUse,
  type Checkout,
  effectiveCheckout,
  GitError,
  InvalidState,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { HostConnection } from "./protocol.ts";
import type { Machine } from "./remote-worker-host.ts";
import { redactUrlCredentials } from "./remote-url.ts";

/** The clone a checkout on a machine was made from. */
export const repoOf = (checkout: Checkout) => checkout.repoRoot ?? checkout.path;

/**
 * Has the machine's host make the thread's worktree again where it was (`CheckoutService.restore`),
 * its refusals kept as this machine's checkouts give them, and says so to `machine.madeAgain`.
 */
export const restoreOnMachine = (
  machine: Pick<Machine, "madeAgain">,
  connection: Pick<HostConnection, "worktrees">,
  request: {
    readonly thread: Thread;
    readonly fromPr: number | undefined;
    readonly afresh?: boolean | undefined;
    readonly openCheckouts: ReadonlyArray<string>;
  },
) =>
  Effect.gen(function* () {
    const { thread, fromPr, afresh, openCheckouts } = request;
    const checkout = effectiveCheckout(thread);
    if (checkout.kind !== "worktree" || checkout.branch === undefined)
      return yield* new InvalidState({
        message: "Only a worktree with a recorded branch can be restored.",
      });
    const restored = yield* connection.worktrees
      .restore({
        repoPath: repoOf(checkout),
        worktreeDir: checkout.path,
        branch: checkout.branch,
        fromPr,
        ...(afresh === true ? { afresh } : {}),
        ...(checkout.untrusted === true ? { untrusted: true } : {}),
        openCheckouts,
      })
      .pipe(
        Effect.mapError((error) =>
          error.reason === "conflict"
            ? new CheckoutInUse({ path: checkout.path, message: error.message })
            : error.reason === "invalidRequest"
              ? new InvalidState({ message: error.message })
              : new GitError({ message: redactUrlCredentials(error.message) }),
        ),
      );
    if (restored.kind === "restored")
      yield* machine.madeAgain?.(thread, checkout.path, restored.afresh === true) ?? Effect.void;
    return restored;
  });
