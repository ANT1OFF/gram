import type * as NodeFs from "node:fs";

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
  /** Linux only. Take a fresh snapshot of plain agy's active file login from this .gemini. */
  readonly antigravityLogin?: string | undefined;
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

/**
 * Carries out `plan` with `fs` in this process, whose working folder it moves: run it in a process
 * of its own (`resetOwnedHome`). It walks the tree one name at a time. It enters a folder only
 * after finding it a real folder, then checks that the folder it is in is that folder, and it
 * reaches anything only by a single name in the folder it is in, so a folder swapped for a link
 * meanwhile is never followed. On Linux it enters through a handle opened without following a
 * link, made private (0700) through that handle; elsewhere through the folder's name, made private
 * once the folder it is in has been checked. Off Linux a folder without search permission is made
 * private through a handle opened without following a link and checked first; one that can't be
 * opened either fails the reset, naming it.
 * Anything that fails but a name gone meanwhile fails the reset. Self-contained: it uses only the
 * `fs` and `process` it is given (`owned-walker.ts` runs it).
 */
/* oxlint-disable unicorn/consistent-function-scoping -- the walk keeps all it uses inside it, needing only the `fs` and `process` it is given */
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
  const fail = (message: string): never => {
    throw Object.assign(new Error(message), { code: "EGRAMRESET" });
  };
  const same = (a: Id, b: Id) => a.dev === b.dev && a.ino === b.ino;
  let here = plan.data;
  let swapped = false;
  const before = (step: string, name?: string, parent = here) => {
    if (plan.failAt === step) fail(`${step} failed`);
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
    if (!same(fs.lstatSync("."), expected)) fail(`${here} changed while Gram reset it`);
  };
  const enter = (name: string): boolean => {
    const found = look(name);
    if (found === undefined || !found.isDirectory()) return false;
    before("enter", name);
    if (handles) {
      const fd = fs.openSync(name, O_PATH | DIRECTORY | NOFOLLOW);
      try {
        if (!same(fs.fstatSync(fd), found)) fail(`${here}/${name} changed while Gram reset it`);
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
        } catch {
          fail(`${here}/${name} can't be entered: make it searchable or remove it`);
        }
        try {
          if (!same(fs.fstatSync(fd!), found)) fail(`${here}/${name} changed while Gram reset it`);
          fs.fchmodSync(fd!, 0o700);
        } finally {
          fs.closeSync(fd!);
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
    fail(`${here}/${name} changed while Gram reset it`);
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
    return fail(`${here}/${name} changed while Gram reset it`);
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
  // Plain agy is authoritative. It replaces files on save, breaking either kind of link.
  // Google's reusable refresh token lets each process refresh independently. Never export a
  // session's replacement back into the person's home. Single-use rotation would need CLI support.
  const loginFiles = new Map<string, Id>();
  const legacy = "antigravity-oauth-token";
  const unified = `${legacy}-unified`;
  const marker = `${unified}-session`;
  const cli = "antigravity-cli";
  const privateFile = (file: NodeFs.Stats) =>
    file.isFile() &&
    file.nlink === 1 &&
    file.uid === proc.getuid?.() &&
    (file.mode & 0o7777) === 0o600;
  // Pin each source component without opening it for reading. Only copyFile sees the bytes.
  // Unlike enter(), this never changes the permissions of anything in the person's home.
  const source = (path: string, use: (pinned: string, found: NodeFs.Stats) => void) => {
    const found = look(path);
    if (found === undefined) return;
    const fd = fs.openSync(path, O_PATH | NOFOLLOW);
    try {
      const pinned = fs.fstatSync(fd);
      if (!same(pinned, found)) fail("Antigravity sign-in changed during reset");
      use(`/proc/self/fd/${fd}`, pinned);
      const after = fs.lstatSync(path);
      if (!same(after, pinned) || (pinned.isFile() && after.ctimeMs !== pinned.ctimeMs))
        fail("Antigravity sign-in changed during reset");
    } finally {
      fs.closeSync(fd);
    }
  };
  const snapshotLogin = (native: string) => {
    source(native, (gemini, root) => {
      if (!root.isDirectory() || plan.native === undefined || !same(root, plan.native))
        fail("Expected a stable ~/.gemini directory with no links");
      source(`${gemini}/${cli}`, (folder, dir) => {
        if (!dir.isDirectory()) fail("Expected a real ~/.gemini/antigravity-cli directory");
        // agy selects the unified login by the existence of an empty file. Recreate just
        // that signal, even for a keyring-backed login. Never fall back to an inactive slot.
        const flag = look(`${folder}/${marker}`);
        if (flag !== undefined) {
          if (!privateFile(flag) || flag.size !== 0) fail("Invalid Antigravity session marker");
          fs.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
          loginFiles.set(marker, fs.lstatSync(marker));
        }
        const name = flag === undefined ? legacy : unified;
        source(`${folder}/${name}`, (token, file) => {
          if (!privateFile(file))
            fail("Expected a private Antigravity sign-in file (0600, no links)");
          before("snapshot", name, `${native}/${cli}`);
          // The sweep removed every old name. Refuse a fresh entry raced into place.
          fs.copyFileSync(token, name, fs.constants.COPYFILE_EXCL);
          loginFiles.set(name, fs.lstatSync(name));
        });
        const after = look(`${folder}/${marker}`);
        if (flag === undefined ? after !== undefined : after === undefined || !same(flag, after))
          fail("Antigravity session marker changed during reset");
      });
    });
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
  if (plan.native !== undefined && same(config, plan.native))
    fail("Native and owned homes coincide");
  if (plan.sweep?.in === "config") sweepHere(plan.sweep.kept);
  leave();
  if (plan.sweep?.in === "home") sweepHere(plan.sweep.kept);
  if (!same(ensure(plan.config), config)) fail(`${here} changed while Gram reset it`);
  if (plan.login !== undefined) keepLogin(plan.login.name, plan.login.target);
  for (const file of plan.files) writeFile(file.rel, file.content);
  let loginFolder: Id | undefined;
  if (plan.antigravityLogin !== undefined) {
    loginFolder = ensure(cli);
    snapshotLogin(plan.antigravityLogin);
    leave();
  }
  leave();
  leave();
  const stillHeld = (name: string, id: Id) => {
    const found = look(name);
    if (found === undefined || found.isSymbolicLink() || !found.isDirectory() || !same(found, id))
      fail(`${here}/${name} changed while Gram reset it`);
    if (!enter(name)) fail(`${here}/${name} changed while Gram reset it`);
  };
  before("final", plan.home);
  stillHeld(plan.home, home);
  stillHeld(plan.config, config);
  for (const { rel, ids } of written) {
    const steps = rel === "" ? [] : rel.split("/");
    steps.forEach((step, at) => stillHeld(step, ids[at]!));
    for (const _ of steps) leave();
  }
  if (loginFolder !== undefined) {
    stillHeld(cli, loginFolder);
    for (const name of [legacy, unified, marker]) {
      const expected = loginFiles.get(name);
      before("check-login", name);
      const found = look(name);
      if (
        expected === undefined
          ? found !== undefined
          : found === undefined || !same(found, expected) || !privateFile(found)
      )
        fail("Antigravity sign-in changed during reset");
    }
    leave();
  }
};
/* oxlint-enable unicorn/consistent-function-scoping */
