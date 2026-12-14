import { isInside, realPathSync } from "@gram/git";
import * as Effect from "effect/Effect";
import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { promisify } from "node:util";

export interface AdoptionScope {
  readonly own: ReadonlySet<number>;
  readonly excluded: ReadonlySet<number>;
  readonly otherCheckouts: ReadonlyArray<string>;
}

const probe = (file: string, args: string[]) =>
  Effect.tryPromise(() =>
    promisify(execFile)(file, args, { env: { LC_ALL: "C" }, timeout: 3000 }),
  ).pipe(Effect.map(({ stdout }) => stdout));

export const processIdentity = (pid: number) =>
  probe("/bin/ps", ["-p", String(pid), "-o", "uid=,stat=,lstart="]).pipe(
    Effect.map((stdout) => {
      const [uid, state, ...start] = stdout.trim().split(/\s+/);
      return Number(uid) === process.getuid?.() && state && !state.startsWith("Z") && start.length
        ? start.join(" ")
        : undefined;
    }),
    Effect.flatMap((start) => {
      if (!start || process.platform !== "linux") return Effect.succeed(start);
      return Effect.tryPromise(async () => {
        const stat = await readFile(`/proc/${pid}/stat`, "utf8");
        const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
        return ticks && /^\d+$/.test(ticks) ? `${start}@${ticks}` : undefined;
      });
    }),
    Effect.orElseSucceed(() => undefined),
  );

const processCwd = (pid: number) =>
  process.platform === "darwin"
    ? probe("/usr/sbin/lsof", ["-a", "-d", "cwd", "-p", String(pid), "-Fn"]).pipe(
        Effect.map((output) => /^n(\/[^\n]+)$/m.exec(output)?.[1]),
      )
    : Effect.tryPromise(() => readlink(`/proc/${pid}/cwd`));

const ownership = (pid: number, parents: ReadonlyMap<number, number>, scope?: AdoptionScope) => {
  const server = new Set<number>();
  for (let p: number | undefined = process.pid; p && !server.has(p); p = parents.get(p))
    server.add(p);
  if (server.has(pid) || pid <= 1 || !parents.has(process.pid)) return "excluded";
  const seen = new Set<number>();
  for (let p: number | undefined = pid; p && p > 1 && !seen.has(p); p = parents.get(p)) {
    seen.add(p);
    if (p === process.pid || scope?.excluded.has(p)) return "excluded";
    if (scope?.own.has(p)) return p === pid ? "excluded" : "own";
    if (p === pid && parents.get(p) === 1) return "detached";
  }
  return "excluded";
};

export const adoptableIdentity = (pid: number, root: string, scope?: AdoptionScope) =>
  Effect.gen(function* () {
    const identity = yield* processIdentity(pid);
    if (!identity) return undefined;
    const snapshot = yield* probe("/bin/ps", ["-axo", "pid=,ppid="]);
    const parents = new Map<number, number>();
    for (const row of snapshot.split("\n")) {
      const [child, parent] = row.trim().split(/\s+/);
      if (child && parent) parents.set(Number(child), Number(parent));
    }
    const owner = ownership(pid, parents, scope);
    if (owner === "excluded") return undefined;
    if (owner === "detached") {
      const dir = yield* processCwd(pid);
      if (!dir) return undefined;
      const cwd = yield* Effect.try(() => realPathSync(dir));
      if (
        !isInside(root, cwd) ||
        scope?.otherCheckouts.some((other) => isInside(root, other) && isInside(other, cwd))
      )
        return undefined;
    }
    return (yield* processIdentity(pid)) === identity ? identity : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
