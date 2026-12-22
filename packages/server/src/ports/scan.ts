import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import { homedir } from "node:os";
import {
  childrenOf,
  parseLsofListeners,
  scanCommands,
  type Command,
  type Listener,
  type ProcessRow,
} from "./pure.ts";

/** One sweep of the machine: listening ports by pid, and the process tree as ppid → children. */
export interface PortScan {
  readonly listening: ReadonlyMap<number, ReadonlyArray<number>>;
  /** Each listening socket with its address; not on Windows, whose sweep leaves them out. */
  readonly listeners?: ReadonlyArray<Listener>;
  readonly children: ReadonlyMap<number, ReadonlyArray<number>>;
  /** Every process by pid, for what runs in the terminals; none found when left out. */
  readonly processes?: ReadonlyMap<number, ProcessRow>;
}

/** `lsof` + `ps`, or `netstat` + CIM on Windows. */
export const liveScan: Effect.Effect<PortScan, unknown, Proc> = Effect.gen(function* () {
  const proc = yield* Proc;
  const commands = scanCommands(process.platform);
  const run = (command: Command) =>
    proc.run(command.file, command.args, {
      cwd: homedir(),
      timeoutMs: 10_000,
      maxOutputBytes: 16_000_000,
    });
  const [listeners, processes] = yield* Effect.all(
    [run(commands.listeners), run(commands.processes)],
    { concurrency: 2 },
  );
  const rows = commands.parseProcesses(processes.stdout);
  return {
    listening: commands.parseListeners(listeners.stdout),
    ...(process.platform === "win32" ? {} : { listeners: parseLsofListeners(listeners.stdout) }),
    children: childrenOf(rows),
    processes: rows,
  };
});
