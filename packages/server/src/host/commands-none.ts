import { AgentUnavailable, InvalidState } from "@gram/contracts";
import { type HostFeature, HostFailed, type HostHello } from "@gram/contracts/host";
import { WorktreeError } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { HostService } from "./protocol.ts";
import { HOST_RUNS_NO_COMMANDS, holdsNoCommands } from "./session-gates.ts";

/** The variable that keeps a joined machine's host from running commands (`hostCommandsFrom`). */
export const HOST_COMMANDS_ENV = "GRAM_HOST_COMMANDS";

/**
 * Whether `GRAM_HOST_COMMANDS` says the host runs no commands. `none` does, and unset or empty
 * doesn't; anything else is an error, so a misspelt value never starts a host that runs them.
 */
export const hostCommandsFrom = (
  value: string | undefined,
): { readonly none: boolean } | { readonly error: string } => {
  const said = value?.trim() ?? "";
  if (said === "") return { none: false };
  return said === "none"
    ? { none: true }
    : { error: `${HOST_COMMANDS_ENV} is "none" or unset; it can't be "${said.slice(0, 40)}".` };
};

/** What such a host's machine doesn't do, as its refusals say it. */
export const HOST_REFUSES_COMMANDS =
  "This machine runs no commands (GRAM_HOST_COMMANDS=none), so it opens no terminals and runs no jobs, dev servers, checks, hooks or repository setup.";

/**
 * Why the host that said `hello` doesn't do what it leaves out: that it runs no commands, else
 * `older`, that its build is from before it.
 */
export const unservedReason = (hello: Pick<HostHello, "features">, older: string): string =>
  hello.features?.includes("runs-no-commands") === true ? HOST_REFUSES_COMMANDS : older;

const NOT_OFFERED: ReadonlySet<HostFeature> = new Set([
  "repository-check-setup",
  "worktree-hooks",
  "worker-jobs",
  "worker-waits",
  "job-tails",
  "loopback-tunnels",
  "open-ports",
  "wip-restore",
  "wip-restore-ref",
  "wip-restore-pending",
  "wip-restore-kept",
  "dream-sessions",
]);

const failed = Effect.fail(new HostFailed({ message: HOST_REFUSES_COMMANDS }));
const invalid = Effect.fail(new InvalidState({ message: HOST_REFUSES_COMMANDS }));
const noWorktree = Effect.fail(
  new WorktreeError({ reason: "failed", message: HOST_REFUSES_COMMANDS, dirty: false }),
);

/**
 * `host` as one that runs no commands, whatever its control plane asks: no terminal, job, dev
 * server, check, hook, clone or worktree, no tunnel to what listens on the machine, and no session
 * but one held to running none (`HostSessionOpen.commands`) or a side chat, which it then holds too.
 * Its hello names `runs-no-commands` and leaves out what it refuses.
 */
export const withoutCommands = (host: HostService): HostService => {
  const { terminals } = host.terminals;
  return {
    ...host,
    hello: {
      ...host.hello,
      capabilities: host.hello.capabilities.filter((capability) => capability !== "checks"),
      features: [
        ...(host.hello.features ?? []).filter(
          (feature) => !(NOT_OFFERED as ReadonlySet<string>).has(feature),
        ),
        "runs-no-commands",
      ],
    },
    terminals: {
      ...host.terminals,
      terminals: { ...terminals, open: () => invalid, input: () => Effect.void },
    },
    sessions: {
      ...host.sessions,
      open: (request) =>
        holdsNoCommands(request)
          ? Effect.map(host.sessions.open({ ...request, commands: "none" }), (opened) => ({
              ...opened,
              addDirectories: false,
            }))
          : Effect.fail(
              new AgentUnavailable({
                agent: request.agent,
                reason: "startup-failed",
                message: HOST_RUNS_NO_COMMANDS,
              }),
            ),
    },
    repos: { ...host.repos, ensure: () => noWorktree },
    worktrees: { ...host.worktrees, create: () => noWorktree, restore: () => noWorktree },
    worktreeHooks: { inspect: () => failed, run: () => failed },
    jobs: {
      running: () => 0,
      observe: () => failed,
      start: () => failed,
      wait: () => failed,
      tail: () => Stream.empty,
    },
    checks: { run: () => failed },
    loopback: {
      open: () => Stream.fail(new HostFailed({ message: HOST_REFUSES_COMMANDS })),
      send: () => failed,
      end: () => Effect.void,
    },
    openPorts: () => Effect.succeed([]),
    ...(host.stop === undefined ? {} : { stop: { ...host.stop, restore: () => failed } }),
  };
};
