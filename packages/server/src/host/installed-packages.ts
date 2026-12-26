import { type AgentEvent, fieldsOf } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";

/**
 * A package a shell call named, as it is on this machine's disk once the call ended: npm, npx and
 * bunx don't print which version they used. `integrity` is the hash the package manager recorded
 * for the archive it downloaded, where a lockfile holds one for exactly this version. `written`
 * says the package was put there since the call started: false for one that was there already, which
 * an install that failed, runs on in the background or was a dry run leaves behind.
 */
export type InstalledPackage = {
  readonly name: string;
  readonly version: string;
  readonly integrity?: string;
  readonly written: boolean;
};

const MOST_COMMAND_CHARS = 16_384;
const MOST_OUTPUT_CHARS = 512 * 1024;
const MOST_FILE_BYTES = 16 * 1024 * 1024;
const MOST_MANIFEST_BYTES = 1024 * 1024;
const MOST_VALUE_CHARS = 128;
const CLOCK_SLACK_MS = 1_000;
const MOST_NAMES = 100;
const MOST_FOLDERS = 8;
const WITHIN = "2 seconds";

const NODE_MANAGER = /(?:^|[\s;&|()'"`/])(?:npm|npx|pnpm|yarn|bun|bunx)(?=\s|$)/;
const SPEC = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@([^\s@/:]+))?$/i;
const EXACT = /^\d+\.\d+\.\d+(?:[-+][a-z0-9.+-]+)?$/i;
const INTEGRITY = /^sha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
const PRINTED = /^(?:\+|installed|[├└]─) ((?:@[^@\s/]+\/)?[^@\s/]+)(?:@| )(\d\S*)/;
const FOLDER_FLAGS = new Set(["-C", "--cwd", "--dir", "--prefix"]);

interface Named {
  readonly name: string;
  readonly spec?: string;
}

interface Place {
  readonly cwd: string;
  readonly startedAt: number;
  readonly tmpDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv;
}

const fileAt = async (path: string, most: number) => {
  try {
    const file = await stat(path);
    return file.isFile() && file.size <= most
      ? { text: await readFile(path, "utf8"), changedAt: file.ctimeMs }
      : undefined;
  } catch {
    return undefined;
  }
};

const parsed = (text: string | undefined): unknown => {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const lockfiles = () => {
  const kept = new Map<string, Promise<unknown>>();
  const once = <T>(path: string, read: (text: string | undefined) => T): Promise<T> => {
    const held = kept.get(path);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each path is read one way only
    if (held !== undefined) return held as Promise<T>;
    const reading = fileAt(path, MOST_FILE_BYTES).then((file) => read(file?.text));
    kept.set(path, reading);
    return reading;
  };
  return {
    text: (path: string) => once(path, (text) => text),
    json: (path: string) => once(path, parsed),
  };
};
type Lockfiles = ReturnType<typeof lockfiles>;

const upFrom = (folder: string): ReadonlyArray<string> => {
  const parent = dirname(folder);
  return parent === folder ? [folder] : [folder, ...upFrom(parent)];
};

const foldersOf = (words: ReadonlyArray<string>, cwd: string): ReadonlyArray<string> => {
  const folders = [cwd];
  let at = cwd;
  words.forEach((word, index) => {
    const next = words[index + 1];
    const [flag = "", value] = word.split("=", 2);
    if (word === "cd" && next !== undefined) folders.push((at = resolve(at, next)));
    else if (FOLDER_FLAGS.has(word) && next !== undefined) folders.push(resolve(at, next));
    else if (FOLDER_FLAGS.has(flag) && value !== undefined) folders.push(resolve(at, value));
  });
  return [...new Set(folders.toReversed())].slice(0, MOST_FOLDERS);
};

const namedIn = (words: ReadonlyArray<string>, output: string): ReadonlyArray<Named> => {
  const found = new Map<string, Named>();
  const add = (name: string, spec: string | undefined) => {
    if (!found.has(name) && found.size < MOST_NAMES)
      found.set(name, { name, ...(spec === undefined ? {} : { spec }) });
  };
  for (const word of words) {
    const spec = SPEC.exec(word);
    if (spec?.[1] !== undefined) add(spec[1], spec[2]);
  }
  for (const line of output.slice(0, MOST_OUTPUT_CHARS).split("\n")) {
    const printed = PRINTED.exec(line.trim());
    if (printed?.[1] !== undefined && SPEC.test(printed[1])) add(printed[1], printed[2]);
  }
  return [...found.values()];
};

const npxFolder = (env: NodeJS.ProcessEnv, spec: string) =>
  join(
    env["npm_config_cache"] ?? join(homedir(), ".npm"),
    "_npx",
    createHash("sha512").update(spec).digest("hex").slice(0, 16),
  );

const bunxFolders = (place: Place, env: NodeJS.ProcessEnv, { name, spec = "latest" }: Named) => {
  const user = process.getuid?.() ?? 0;
  const cache =
    env["BUN_INSTALL_CACHE_DIR"] ??
    join(env["BUN_INSTALL"] ?? join(homedir(), ".bun"), "install", "cache");
  const kept = `${name}@${spec}`;
  return [
    join(cache, `.bunx-${user}`, kept),
    ...(place.tmpDir === undefined ? [] : [join(place.tmpDir, `bunx-${user}-${kept}`)]),
  ];
};

const globalFolders = (env: NodeJS.ProcessEnv) => [
  ...(env["PATH"] ?? "")
    .split(delimiter)
    .filter((folder) => basename(folder) === "bin")
    .map((folder) => join(dirname(folder), "lib")),
  join(env["BUN_INSTALL"] ?? join(homedir(), ".bun"), "install", "global"),
];

const versionIn = async (folder: string, name: string) => {
  const file = await fileAt(
    join(folder, "node_modules", name, "package.json"),
    MOST_MANIFEST_BYTES,
  );
  if (file === undefined) return undefined;
  const manifest = fieldsOf(parsed(file.text));
  const version = manifest.get("version");
  return manifest.get("name") === name &&
    typeof version === "string" &&
    version.length <= MOST_VALUE_CHARS &&
    EXACT.test(version)
    ? { version, changedAt: file.changedAt }
    : undefined;
};

const npmIntegrity = (lock: unknown, name: string, version: string): unknown => {
  for (const [path, entry] of fieldsOf(fieldsOf(lock).get("packages"))) {
    if (path !== `node_modules/${name}` && !path.endsWith(`/node_modules/${name}`)) continue;
    const fields = fieldsOf(entry);
    if (fields.get("version") === version) return fields.get("integrity");
  }
  return undefined;
};

const bunIntegrity = (lock: string, name: string, version: string) =>
  lock
    .split("\n")
    .find((line) => line.includes(`["${name}@${version}"`))
    ?.match(/"(sha\d+-[^"]+)"\],?\s*$/)?.[1];

const pnpmIntegrity = (lock: string, name: string, version: string) => {
  const lines = lock.split("\n");
  const at = lines.findIndex(
    (line) => line === `  ${name}@${version}:` || line === `  '${name}@${version}':`,
  );
  return at < 0 ? undefined : lines[at + 1]?.match(/integrity: ([^,}\s]+)/)?.[1];
};

const yarnIntegrity = (lock: string, name: string, version: string) =>
  lock
    .split(/\n\n+/)
    .find(
      (block) =>
        (block.startsWith(`${name}@`) || block.startsWith(`"${name}@`)) &&
        block.includes(`\n  version "${version}"\n`),
    )
    ?.match(/\n {2}integrity (\S+)/)?.[1];

const integrityIn = async (locks: Lockfiles, folder: string, name: string, version: string) => {
  for (const each of upFrom(folder)) {
    const text = async (path: string, read: typeof bunIntegrity) => {
      const lock = await locks.text(join(each, path));
      return lock === undefined ? undefined : read(lock, name, version);
    };
    const found =
      npmIntegrity(
        await locks.json(join(each, "node_modules/.package-lock.json")),
        name,
        version,
      ) ??
      (await text("bun.lock", bunIntegrity)) ??
      (await text("node_modules/.pnpm/lock.yaml", pnpmIntegrity)) ??
      (await text("yarn.lock", yarnIntegrity));
    if (typeof found === "string" && found.length <= MOST_VALUE_CHARS && INTEGRITY.test(found))
      return found;
  }
  return undefined;
};

/**
 * The Node packages `command` named, or its output listed, as they are on disk now. Words that
 * aren't packages find nothing. A package asked for at an exact version is told only when that
 * version is there, and nothing is told of `dlx`, whose folder can't be known from the command.
 */
export const installedPackages = async (
  command: string,
  output: string,
  place: Place,
): Promise<ReadonlyArray<InstalledPackage>> => {
  const line = command.slice(0, MOST_COMMAND_CHARS);
  if (!NODE_MANAGER.test(line)) return [];
  const words = line.split(/[\s;&|()'"`]+/).filter((word) => word !== "");
  if (words.includes("dlx")) return [];
  const env = place.env ?? process.env;
  const has = (...any: ReadonlyArray<string>) => any.some((word) => words.includes(word));
  const npx = has("npx", "exec");
  const bunx = has("bunx", "x");
  const near = foldersOf(words, place.cwd).flatMap(upFrom);
  const local = [
    ...new Set(has("-g", "--global", "global") ? [...globalFolders(env), ...near] : near),
  ];
  const locks = lockfiles();
  const found: Array<InstalledPackage> = [];
  for (const named of namedIn(words, output)) {
    const { name, spec } = named;
    const fetched = [
      ...(npx ? [npxFolder(env, spec === undefined ? name : `${name}@${spec}`)] : []),
      ...(bunx ? bunxFolders(place, env, named) : []),
    ];
    const folders = spec === undefined ? [...local, ...fetched] : [...fetched, ...local];
    for (const folder of folders) {
      const there = await versionIn(folder, name);
      if (there === undefined) continue;
      const { version, changedAt } = there;
      if (spec !== undefined && EXACT.test(spec) && spec !== version) continue;
      const integrity = await integrityIn(locks, folder, name, version);
      found.push({
        name,
        version,
        ...(integrity === undefined ? {} : { integrity }),
        written: changedAt >= place.startedAt - CLOCK_SLACK_MS,
      });
      break;
    }
  }
  return found;
};

const outputOf = (output: unknown): string => {
  if (typeof output === "string") return output;
  const stdout = fieldsOf(output).get("stdout");
  return typeof stdout === "string" ? stdout : "";
};

/**
 * A session's events, with the packages a finished `Bash` call named put on its result as
 * `toolMetadata.installedPackages`. The result waits for them at most `WITHIN`, and goes on
 * without them when they can't be read.
 */
export const withInstalledPackages = (
  events: Stream.Stream<AgentEvent>,
  place: Omit<Place, "startedAt">,
): Stream.Stream<AgentEvent> =>
  Stream.suspend(() => {
    let cwd = place.cwd;
    const running = new Map<
      string,
      Pick<Place, "cwd" | "startedAt"> & { readonly command: string }
    >();
    return Stream.mapEffect(events, (event): Effect.Effect<AgentEvent> => {
      if (event.type === "cwd") cwd = event.cwd;
      if (event.type !== "chunk") return Effect.succeed(event);
      const { chunk } = event;
      if (chunk.type === "tool-input-available" && chunk.toolName === "Bash") {
        const input = fieldsOf(chunk.input);
        const command = input.get("command");
        const at = input.get("cwd");
        if (typeof command === "string" && NODE_MANAGER.test(command))
          return Effect.map(Clock.currentTimeMillis, (startedAt) => {
            running.set(chunk.toolCallId, {
              command,
              cwd: typeof at === "string" ? at : cwd,
              startedAt,
            });
            return event;
          });
        return Effect.succeed(event);
      }
      if (
        chunk.type !== "tool-output-error" &&
        (chunk.type !== "tool-output-available" || chunk.preliminary === true)
      )
        return Effect.succeed(event);
      const call = running.get(chunk.toolCallId);
      if (call === undefined) return Effect.succeed(event);
      running.delete(chunk.toolCallId);
      const output = chunk.type === "tool-output-error" ? chunk.errorText : outputOf(chunk.output);
      return Effect.tryPromise(() =>
        installedPackages(call.command, output, {
          ...place,
          cwd: call.cwd,
          startedAt: call.startedAt,
        }),
      ).pipe(
        Effect.timeout(WITHIN),
        Effect.map((packages) =>
          packages.length === 0
            ? event
            : {
                ...event,
                chunk: { ...chunk, toolMetadata: { installedPackages: packages } },
              },
        ),
        Effect.orElseSucceed(() => event),
      );
    });
  });
