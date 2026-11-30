import { descendants } from "../ports/pure.ts";
import type { PortScan } from "../ports/scan.ts";

/**
 * Work on a host that no session, check or terminal's foreground says is there, counted for an
 * unforced stop, which a pause asks: each terminal shell with a job left running in the
 * background (anything in its process tree beside the shell, once nothing runs in its
 * foreground), and each process that listens on a port and isn't the host itself or one of its
 * agents (a dev server or a preview, in a terminal, under an agent's tool or left behind with its
 * parent gone). `undefined` when the machine couldn't be swept: that is unknown, and so not idle.
 *
 * A process left behind that listens on nothing and has no terminal isn't seen: what no terminal,
 * session or port owns can't be told apart from the machine's own.
 */
export const detachedWork = (
  swept: PortScan | undefined,
  host: number,
  shells: ReadonlyArray<number>,
): number | undefined => {
  if (swept?.processes === undefined) return undefined;
  const { children, listening, processes } = swept;
  const own = new Set([host, ...(children.get(host) ?? [])]);
  let found = 0;
  for (const shell of shells) {
    const tree = descendants(children, [shell]);
    tree.delete(shell);
    if ([...tree].some((pid) => processes.has(pid))) found += 1;
  }
  for (const [pid, ports] of listening) if (ports.length > 0 && !own.has(pid)) found += 1;
  return found;
};
