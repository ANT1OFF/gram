import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type * as NodeFs from "node:fs";
import { constants } from "node:os";

/**
 * What a reset keeps at a path: a real folder and all in it, a regular file with no other name, or
 * a login the CLI may hold as a link (`login`), kept as it stands and never followed. `drop`
 * removes what is at a path inside a kept folder, which is otherwise kept whole.
 */
export type Kept = "folder" | "file" | "login" | "drop";

/** One reset of a home of Gram's own for a CLI, and the config folder in it. */
export interface ResetPlan {
  /** Gram's data folder, which a link may lead to. */
  readonly data: string;
  /** The home's name in `data`, and the config folder's name in the home. */
  readonly home: string;
  readonly config: string;
  /** The person's own config folder, which the config folder must not be. */
  readonly native?: { readonly dev: number; readonly ino: number } | undefined;
  /** Empties the home or the config folder of all but `kept` (paths relative to it, `*` a glob). */
  readonly sweep?:
    | { readonly in: "home" | "config"; readonly kept: Readonly<Record<string, Kept>> }
    | undefined;
  /** Makes `name` in the config folder a link to the person's login `target`. */
  readonly login?: { readonly name: string; readonly target: string } | undefined;
  /**
   * Linux only. Copy plain agy's active login from this .gemini. The empty marker selects the
   * unified slot. agy replaces files on save, so either kind of link would break. A fresh
   * snapshot uses Google's reusable refresh token without ever writing a session's changes back.
   */
  readonly antigravityLogin?: string | undefined;
  /** Parent watchdog deadline. Leave time to clean up after terminating the copier. */
  readonly deadline?: number;
  /** Files written in the config folder, by path relative to it. */
  readonly files: ReadonlyArray<{ readonly rel: string; readonly content: string }>;
  /** Tests only: how folders are entered, whatever the platform offers. */
  readonly enter?: "handle" | "chdir" | undefined;
  /**
   * Tests only: before step `at` inside `path`, moves `path` to `<with>.moved` and puts a link to
   * `with` in its place, or `with` itself (`as: "folder"`).
   */
  readonly swap?:
    | {
        readonly at: string;
        readonly path: string;
        readonly with: string;
        readonly as?: "link" | "folder" | undefined;
      }
    | undefined;
  /** Tests only: fails step `at`. */
  readonly failAt?: string | undefined;
}

const operations = [
  "Reset filesystem",
  "Verify reset folder",
  "Enter reset folder",
  "Antigravity sign-in snapshot",
  "Start reset process",
  "Open reset channel",
  "the reset gave no answer: its process ended",
  "Wait for reset process",
] as const;

/** Only known operations and error codes may cross the walker and agent boundaries. */
export class ResetFailure extends Error {
  readonly operation: string;
  readonly code: string;

  constructor(operation: (typeof operations)[number], cause?: unknown) {
    const code =
      typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
    const safeCode =
      typeof code === "string" && Object.hasOwn(constants.errno, code) ? code : "EGRAMRESET";
    super(`${operation} (${safeCode})`);
    this.operation = operation;
    this.code = safeCode;
  }

  static from(error: unknown): ResetFailure {
    const operation =
      typeof error === "object" && error !== null && "operation" in error
        ? operations.find((name) => name === error.operation)
        : undefined;
    return new ResetFailure(operation ?? "Reset filesystem", error);
  }
}

/**
 * Carries out `plan` with `fs` in this process, whose working folder it moves: run it in a process
 * of its own (`resetOwnedHome`). It walks the tree one name at a time. It enters a folder only
 * after finding it a real folder, then checks that the folder it is in is that folder, and it
 * reaches anything only by a single name in the folder it is in, so a folder swapped for a link
 * meanwhile is never followed. On Linux it enters through a handle opened without following a
 * link, made private (0700) through that handle; elsewhere through the folder's name, made private
 * once the folder it is in has been checked. Off Linux a folder without search permission is made
 * private through a handle opened without following a link and checked first; one that can't be
 * opened either fails the reset.
 * Anything that fails but a name gone meanwhile fails the reset. The Linux login transfer runs the system
 * file copier with pinned descriptors so a source mode change cannot affect the 0600 destination.
 * Only publish after validation. Hold the descriptors until the final identity checks to allow
 * rollback through the original directory even if its name changes. Rollback moves a candidate
 * aside and checks the moved inode, restoring a raced replacement without overwriting another
 * writer. A second collision leaves the displaced file under its recovery name.
 * The final source checks commit the synced snapshot. Releasing handles afterwards cannot
 * reject that commit or prevent another release. No contents pass through JS.
 */
/* oxlint-disable unicorn/consistent-function-scoping -- the walk shares its filesystem and process with the nested steps */
export const walkOwnedHome = (
  fs: typeof NodeFs,
  proc: Pick<NodeJS.Process, "chdir" | "platform" | "pid" | "getuid">,
  plan: ResetPlan,
): void => {
  const O_PATH = 0o10000000;
  const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
  const DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
  const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
  const handles = (plan.enter ?? (proc.platform === "linux" ? "handle" : "chdir")) === "handle";
  type Id = { readonly dev: number; readonly ino: number };
  const code = (error: unknown) =>
    error instanceof Error && "code" in error ? String(error.code) : undefined;
  const fail = (): never => {
    throw new ResetFailure("Verify reset folder");
  };
  const same = (a: Id, b: Id) => a.dev === b.dev && a.ino === b.ino;
  let here = plan.data;
  let swapped = false;
  const before = (step: string, name?: string, parent = here) => {
    if (plan.failAt === step) fail();
    const swap = plan.swap;
    if (swap === undefined || swapped || step !== swap.at) return;
    const target = name === undefined ? parent : `${parent}/${name}`;
    const depth = swap.path.split("/").length;
    if (target.split("/").slice(0, depth).join("/") !== swap.path) return;
    swapped = true;
    fs.renameSync(swap.path, `${swap.with}.moved`);
    if (swap.as === "folder") fs.renameSync(swap.with, swap.path);
    else fs.symlinkSync(swap.with, swap.path);
  };
  const look = (name: string) => {
    try {
      return fs.lstatSync(name);
    } catch (error) {
      if (code(error) === "ENOENT") return undefined;
      throw error;
    }
  };
  const held: Array<Id> = [];
  const verifyHere = (expected: Id) => {
    if (!same(fs.lstatSync("."), expected)) fail();
  };
  const enter = (name: string): boolean => {
    const found = look(name);
    if (found === undefined || !found.isDirectory()) return false;
    before("enter", name);
    if (handles) {
      const fd = fs.openSync(name, O_PATH | DIRECTORY | NOFOLLOW);
      try {
        if (!same(fs.fstatSync(fd), found)) fail();
        fs.chmodSync(`/proc/self/fd/${fd}`, 0o700);
        proc.chdir(`/proc/self/fd/${fd}`);
      } finally {
        fs.closeSync(fd);
      }
    } else {
      try {
        proc.chdir(name);
      } catch (error) {
        if (code(error) !== "EACCES") throw error;
        let fd: number | undefined;
        try {
          fd = fs.openSync(name, fs.constants.O_RDONLY | DIRECTORY | NOFOLLOW | NONBLOCK);
        } catch (openError) {
          throw new ResetFailure("Enter reset folder", openError);
        }
        try {
          if (!same(fs.fstatSync(fd), found)) fail();
          fs.fchmodSync(fd, 0o700);
        } finally {
          fs.closeSync(fd);
        }
        proc.chdir(name);
      }
    }
    here = `${here}/${name}`;
    verifyHere(found);
    if (!handles) fs.chmodSync(".", 0o700);
    held.push(found);
    return true;
  };
  const leave = () => {
    held.pop();
    before("leave");
    proc.chdir("..");
    here = here.slice(0, here.lastIndexOf("/"));
    verifyHere(held[held.length - 1]!);
  };
  const ATTEMPTS = 4;
  const remove = (name: string): void => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const found = look(name);
      if (found === undefined) return;
      if (!found.isDirectory()) {
        before("unlink", name);
        try {
          fs.unlinkSync(name);
          return;
        } catch (error) {
          if (code(error) === "ENOENT") return;
          if (proc.platform === "win32" && found.isSymbolicLink()) {
            fs.rmdirSync(name);
            return;
          }
          throw error;
        }
      }
      if (!enter(name)) continue;
      for (const each of fs.readdirSync(".")) remove(each);
      leave();
      before("rmdir", name);
      try {
        fs.rmdirSync(name);
        return;
      } catch (error) {
        const why = code(error);
        if (why === "ENOENT") return;
        if (why !== "ENOTEMPTY" && why !== "EEXIST" && why !== "ENOTDIR") throw error;
      }
    }
    fail();
  };
  const ensure = (name: string): Id => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const found = look(name);
      if (found !== undefined && !found.isDirectory()) remove(name);
      if (found === undefined || !found.isDirectory()) {
        before("mkdir", name);
        try {
          fs.mkdirSync(name, { mode: 0o700 });
        } catch (error) {
          if (code(error) !== "EEXIST") throw error;
        }
      }
      if (enter(name)) return held[held.length - 1]!;
    }
    return fail();
  };

  const pattern = (step: string) =>
    new RegExp(
      `^${step
        .split("*")
        .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
        .join(".*")}$`,
      "s",
    );
  const matcher = (paths: ReadonlyArray<string>) => {
    const patterns = paths.map((path) => path.split("/").map(pattern));
    return (rel: string): ReadonlyArray<number> => {
      const steps = rel.split("/");
      return patterns.flatMap((each, index) =>
        each.length === steps.length && each.every((step, at) => step.test(steps[at]!))
          ? [index]
          : [],
      );
    };
  };
  const ancestors = (paths: ReadonlyArray<string>) => [
    ...new Set(
      paths.flatMap((path) =>
        path
          .split("/")
          .slice(0, -1)
          .map((_, at, steps) => steps.slice(0, at + 1).join("/")),
      ),
    ),
  ];
  const sweepHere = (kept: Readonly<Record<string, Kept>>) => {
    const entries = Object.entries(kept).filter(([, want]) => want !== "drop");
    const dropped = Object.entries(kept).flatMap(([path, want]) => (want === "drop" ? [path] : []));
    const keptAt = matcher(entries.map(([path]) => path));
    const wayAt = matcher(ancestors(entries.map(([path]) => path)));
    const dropAt = matcher(dropped);
    const dropWayAt = matcher(ancestors(dropped));
    const keeps = (want: Kept, found: NodeFs.Stats) =>
      want === "folder"
        ? found.isDirectory()
        : want === "file"
          ? found.isFile() && found.nlink === 1
          : (found.isFile() && found.nlink === 1) || found.isSymbolicLink();
    const sweep = (prefix: string, keepRest: boolean): void => {
      for (const name of fs.readdirSync(".")) {
        const rel = prefix === "" ? name : `${prefix}/${name}`;
        const found = look(name);
        if (found === undefined) continue;
        if (dropAt(rel).length > 0) {
          remove(name);
          continue;
        }
        const keptHere = keepRest || keptAt(rel).some((index) => keeps(entries[index]![1], found));
        const dropBelow = dropWayAt(rel).length > 0;
        if (keptHere && !(found.isDirectory() && dropBelow)) continue;
        if ((wayAt(rel).length > 0 || (keptHere && dropBelow)) && found.isDirectory()) {
          if (enter(name)) {
            sweep(rel, keptHere);
            leave();
          }
          continue;
        }
        remove(name);
      }
    };
    sweep("", false);
  };

  const written: Array<{ rel: string; ids: ReadonlyArray<Id> }> = [];
  const writeFile = (rel: string, content: string) => {
    const steps = rel.split("/");
    const name = steps.pop()!;
    const ids = steps.map(ensure);
    if (look(name)?.isDirectory() === true) remove(name);
    const temp = `.${name}.${proc.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    before("write", temp);
    const fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
      0o600,
    );
    let placed = false;
    try {
      try {
        fs.writeFileSync(fd, content);
        fs.fchmodSync(fd, 0o600);
      } finally {
        fs.closeSync(fd);
      }
      before("rename", name);
      fs.renameSync(temp, name);
      placed = true;
    } finally {
      if (!placed) fs.rmSync(temp, { force: true });
    }
    for (const _ of steps) leave();
    written.push({ rel: steps.join("/"), ids });
  };
  const cli = "antigravity-cli";
  const snapshotLogin = (native: string, verifyFolders: () => void) => {
    const legacy = "antigravity-oauth-token";
    const unified = `${legacy}-unified`;
    const marker = `${unified}-session`;
    const privateFile = (file: NodeFs.Stats) =>
      file.isFile() &&
      file.nlink === 1 &&
      file.uid === proc.getuid?.() &&
      (file.mode & 0o7777) === 0o600;
    const pinned = (fd: number) => `/proc/self/fd/${fd}`;
    const descriptors: number[] = [];
    const checks: Array<() => void> = [];
    const staged = new Map<string, { fd: number; temp: string; size: number }>();
    const pinSource = (path: string) => {
      const found = look(path);
      if (found === undefined) {
        checks.push(() => {
          if (look(path) !== undefined) fail();
        });
        return undefined;
      }
      const fd = fs.openSync(path, O_PATH | NOFOLLOW);
      descriptors.push(fd);
      const file = fs.fstatSync(fd);
      if (!same(file, found)) fail();
      checks.push(() => {
        const now = fs.lstatSync(path);
        if (
          !same(file, now) ||
          (file.isFile() &&
            (!privateFile(now) || file.ctimeMs !== now.ctimeMs || file.size !== now.size))
        )
          fail();
      });
      return { fd, file };
    };
    const stage = (name: string, size: number) => {
      const temp = `.${name}.stage-${randomUUID()}.tmp`;
      const fd = fs.openSync(
        temp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
        0o600,
      );
      descriptors.push(fd);
      staged.set(name, { temp, fd, size });
      if (!privateFile(fs.fstatSync(fd))) fail();
      return fd;
    };
    const validate = (path: string, fd: number, size: number) => {
      const current = fs.lstatSync(path);
      if (!same(fs.fstatSync(fd), current) || !privateFile(current) || current.size !== size)
        fail();
    };
    const stageActiveLogin = () => {
      const root = pinSource(native);
      if (root === undefined) return;
      if (!root.file.isDirectory() || plan.native === undefined || !same(root.file, plan.native))
        fail();
      const folder = pinSource(`${pinned(root.fd)}/${cli}`);
      if (folder === undefined) return;
      if (!folder.file.isDirectory()) fail();
      const flag = pinSource(`${pinned(folder.fd)}/${marker}`);
      if (flag !== undefined) {
        if (!privateFile(flag.file) || flag.file.size !== 0) fail();
        stage(marker, 0);
      }
      const name = flag === undefined ? legacy : unified;
      const token = pinSource(`${pinned(folder.fd)}/${name}`);
      if (token === undefined) return;
      if (!privateFile(token.file)) fail();
      const blockSize = 4096;
      const maxBlocks = 256;
      if (token.file.size > blockSize * maxBlocks)
        throw new ResetFailure("Antigravity sign-in snapshot", { code: "EFBIG" });
      const dest = stage(name, token.file.size);
      before("snapshot", name, `${native}/${cli}`);
      const timeout = Math.min(5000, (plan.deadline ?? Infinity) - Date.now() - 5000);
      if (timeout <= 0)
        throw new ResetFailure("Antigravity sign-in snapshot", { code: "ETIMEDOUT" });
      const copy = spawnSync(
        "/bin/dd",
        [
          "if=/proc/self/fd/3",
          "of=/proc/self/fd/4",
          "conv=notrunc",
          `bs=${blockSize}`,
          `count=${maxBlocks}`,
        ],
        {
          env: {},
          stdio: ["ignore", "ignore", "ignore", token.fd, dest],
          timeout,
          killSignal: "SIGKILL",
        },
      );
      if (copy.error) throw copy.error;
      if (copy.status !== 0)
        throw Object.assign(new Error("Sign-in transfer failed"), { code: "EIO" });
    };
    const directory = fs.openSync(".", O_PATH | DIRECTORY);
    descriptors.push(directory);
    const withdraw = (entry: string, fd: number) => {
      const path = `${pinned(directory)}/${entry}`;
      const found = look(path);
      if (found === undefined || !same(found, fs.fstatSync(fd))) return;
      const retired = `${pinned(directory)}/.${legacy}.rollback-${randomUUID()}`;
      fs.renameSync(path, retired);
      if (!same(fs.lstatSync(retired), found)) fs.linkSync(retired, path);
      fs.unlinkSync(retired);
    };
    try {
      stageActiveLogin();
      for (const check of checks) check();
      for (const { temp, fd, size } of staged.values()) {
        validate(temp, fd, size);
        fs.fsyncSync(fd);
      }
      for (const [name, { temp }] of staged) {
        fs.linkSync(temp, name);
        fs.unlinkSync(temp);
      }
      verifyFolders();
      for (const name of [legacy, unified, marker]) {
        before("check-login", name);
        const expected = staged.get(name);
        if (expected !== undefined) validate(name, expected.fd, expected.size);
        else if (look(name) !== undefined) fail();
      }
      for (const check of checks) check();
    } catch (error) {
      let failure = error;
      const attempt = (step: () => void) => {
        try {
          step();
        } catch (cleanupError) {
          failure = cleanupError;
        }
      };
      for (const [name, { temp, fd }] of staged) {
        attempt(() => fs.ftruncateSync(fd, 0));
        for (const entry of [temp, name]) attempt(() => withdraw(entry, fd));
      }
      throw failure;
    } finally {
      for (const fd of descriptors) {
        try {
          fs.closeSync(fd);
        } catch {
          continue;
        }
      }
    }
  };
  const keepLogin = (name: string, target: string) => {
    const found = look(name);
    if (found !== undefined && found.isSymbolicLink() && fs.readlinkSync(name) === target) return;
    const theirs = fs.lstatSync(target, { throwIfNoEntry: false })?.mtimeMs;
    if (
      found !== undefined &&
      found.isFile() &&
      found.nlink === 1 &&
      found.mtimeMs > (theirs ?? -1)
    ) {
      before("rename", name);
      fs.renameSync(name, target);
    } else if (found !== undefined) remove(name);
    before("link", name);
    fs.symlinkSync(target, name, "file");
  };

  proc.chdir(plan.data);
  const data = fs.lstatSync(".");
  held.push(data);
  const home = ensure(plan.home);
  const config = ensure(plan.config);
  if (plan.native !== undefined && same(config, plan.native)) fail();
  if (plan.sweep?.in === "config") sweepHere(plan.sweep.kept);
  leave();
  if (plan.sweep?.in === "home") sweepHere(plan.sweep.kept);
  if (!same(ensure(plan.config), config)) fail();
  if (plan.login !== undefined) keepLogin(plan.login.name, plan.login.target);
  for (const file of plan.files) writeFile(file.rel, file.content);
  const stillHeld = (name: string, id: Id) => {
    const found = look(name);
    if (found === undefined || found.isSymbolicLink() || !found.isDirectory() || !same(found, id))
      fail();
    if (!enter(name)) fail();
  };
  const verifyFolders = () => {
    leave();
    leave();
    before("final", plan.home);
    stillHeld(plan.home, home);
    stillHeld(plan.config, config);
    for (const { rel, ids } of written) {
      const steps = rel === "" ? [] : rel.split("/");
      steps.forEach((step, at) => stillHeld(step, ids[at]!));
      for (const _ of steps) leave();
    }
  };
  if (plan.antigravityLogin === undefined) {
    verifyFolders();
    return;
  }
  try {
    const folder = ensure(cli);
    snapshotLogin(plan.antigravityLogin, () => {
      leave();
      verifyFolders();
      stillHeld(cli, folder);
    });
  } catch (error) {
    throw new ResetFailure("Antigravity sign-in snapshot", error);
  }
};
/* oxlint-enable unicorn/consistent-function-scoping */
