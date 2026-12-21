import { isCredentialPath, CENSOR, MAX_JOB_COMMAND, redactText, secretName } from "@gram/contracts";
import { realPathSync, relativeInside, isStrictlyInside } from "@gram/git";
import { openOutside } from "../fs/files.ts";
import { insideSecret, realSecretPaths, refuseSecretNow } from "../fs/secret-paths.ts";
import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { unescape as decodeUserinfo } from "node:querystring";
import { StringDecoder } from "node:string_decoder";
import * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import { adoptedLog, liveLog } from "./live-tail.ts";
import { waitForPidLoss } from "./pid-exit.ts";
import { adoptableIdentity, type AdoptionScope } from "./adoption.ts";

export interface JobRequest {
  readonly adoption?: AdoptionScope;
  readonly root: string;
  readonly loginPath?: string;
  readonly secrets?: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly command?: string;
  readonly pid?: number;
  readonly logPath?: string;
}

export interface JobEnd {
  readonly state: "lost" | "exited";
  readonly code?: number;
  readonly signal?: string;
  readonly tail: string;
}

export interface JobProcess {
  readonly pid: number;
  readonly ended: Effect.Effect<JobEnd>;
  readonly updates: Stream.Stream<string>;
}

const proxyNames = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];

const networkEnvironment = () => {
  const env: Record<string, string> = {};
  for (const name of [
    ...proxyNames,
    "NO_PROXY",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "REQUESTS_CA_BUNDLE",
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
};

const MIN_PROXY_MATCH = 4;

const proxyPatterns = (env: NodeJS.ProcessEnv) => {
  const values = new Set<string>();
  for (const name of proxyNames) {
    const value = env[name];
    if (!value) continue;
    values.add(value);
    const address = value.includes("://") ? value : "http://" + value;
    const url = URL.parse(address);
    if (url && value.length >= MIN_PROXY_MATCH) values.add(url.href);
    const authority = address.slice(address.indexOf("://") + 3).split(/[/?#]/, 1)[0]!;
    const at = authority.lastIndexOf("@");
    if (at < 1) continue;
    const raw = authority.slice(0, at);
    const forms = new Set([raw]);
    if (url) forms.add(url.username + ":" + url.password);
    forms.add(decodeUserinfo(raw));
    for (const form of forms) {
      values.add(form);
      const pair = form.includes(":") ? form : form + ":";
      values.add(Buffer.from(pair).toString("base64"));
    }
  }
  return [...values].filter((value) => value.length >= MIN_PROXY_MATCH);
};

const MAX_LINE = 1024;
const MAX_LINES = 20;
const MAX_TAIL = 4096;

const scrubUrl = (value: string) => {
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      [...url.searchParams.keys()].some((key) => key.toLowerCase() === "boot" || secretName(key)) ||
      /[?#&](?:boot|token|key)=/i.test(url.hash)
    )
      return CENSOR;
    return value;
  } catch {
    return CENSOR;
  }
};

export const scrubLine = (input: string) => {
  const line = stripVTControlCharacters(input).replaceAll("\t", "  ");
  if (line.length > MAX_LINE || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(line)) return CENSOR;
  const assignment = /^\s*(?:(?:export|(?:declare|typeset)\s+-x)\s+)?([\w.-]+)\s*[:=]/.exec(line);
  if (assignment?.[1] && secretName(assignment[1])) return CENSOR;
  return redactText(
    line
      .replace(/[a-z][\w+.-]*:\/\/[^\s<>"']+/gi, scrubUrl)
      .replace(/\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+/g, CENSOR),
  );
};

const lineScrubber = () => {
  const hidden = proxyPatterns(process.env);
  let key = false;
  return (raw: string) => {
    if (/-----BEGIN /.test(raw)) key = true;
    const line = key || hidden.some((value) => raw.includes(value)) ? CENSOR : scrubLine(raw);
    if (/-----END /.test(raw)) key = false;
    return line;
  };
};

export const scrubCommand = (command: string) =>
  command.split(/\r?\n/).map(lineScrubber()).join("\n").slice(0, MAX_JOB_COMMAND) || CENSOR;

export const logTail = () => {
  const scrub = lineScrubber();
  const lines: string[] = [];
  const append = (raw: string) => {
    lines.push(scrub(raw));
    if (lines.length > MAX_LINES) lines.shift();
  };
  return {
    append,
    text: () => lines.join("\n").slice(-MAX_TAIL),
  };
};

export const filterOutput = (env: NodeJS.ProcessEnv, emit: (bytes: Buffer) => void) => {
  const patterns = proxyPatterns(env)
    .map((value) => Buffer.from(value))
    .toSorted((a, b) => b.length - a.length);
  const censor = Buffer.from(CENSOR);
  let held = Buffer.alloc(0);
  return (chunk: Buffer, final = false) => {
    const data = held.length ? Buffer.concat([held, chunk]) : chunk;
    let limit = data.length;
    if (!final && patterns.length) {
      limit = Math.max(0, data.length - patterns[0]!.length + 1);
      if (patterns.every((p) => !p.includes(10))) limit = Math.max(limit, data.lastIndexOf(10) + 1);
    }
    let start = 0;
    while (start < limit) {
      let next = limit;
      let length = 0;
      for (const pattern of patterns) {
        const index = data.indexOf(pattern, start);
        if (index >= 0 && index < next) {
          next = index;
          length = pattern.length;
        }
      }
      if (next > start) emit(data.subarray(start, next));
      if (length) emit(censor);
      start = next + length;
    }
    held = Buffer.from(data.subarray(start));
  };
};

const collect = (
  stream: NodeJS.ReadableStream,
  append: (line: string) => void,
  network: NodeJS.ProcessEnv,
  fd?: number,
) => {
  let pending = "";
  const decoder = new StringDecoder("utf8");
  const write = filterOutput(network, (bytes) => {
    if (fd !== undefined) {
      try {
        let offset = 0;
        while (offset < bytes.length) {
          const written = writeSync(fd, bytes, offset, bytes.length - offset);
          if (!written) break;
          offset += written;
        }
      } catch {
        fd = undefined;
      }
    }
    const chunk = decoder.write(bytes);
    const parts = chunk.split(/\r?\n/);
    for (const [i, part] of parts.entries()) {
      if (pending.length <= MAX_LINE) pending += part.slice(0, MAX_LINE + 1);
      if (i < parts.length - 1) {
        append(pending);
        pending = "";
      }
    }
  });
  stream.on("data", (chunk: Buffer) => write(chunk));
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    write(Buffer.alloc(0), true);
    pending += decoder.end();
    if (pending) append(pending);
  };
  stream.once("end", finish);
  return finish;
};

export const inside = (root: string, path: string) => {
  const rel = relativeInside(root, path);
  if (
    rel === undefined ||
    rel.split(sep).some((part) => part.toLowerCase() === ".git") ||
    isCredentialPath(path)
  )
    throw new Error("Outside checkout");
  return path;
};

const openLog = (root: string, cwd: string, name: string, secrets: ReadonlyArray<string>) => {
  const path = resolve(cwd, name);
  const target = inside(root, resolve(realPathSync(dirname(path)), basename(path)));
  if (insideSecret(target, secrets)) throw new Error("Invalid log");
  const fd = openSync(
    target,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  const stat = fstatSync(fd);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid?.() ||
    realPathSync(target) !== target
  ) {
    closeSync(fd);
    throw new Error("Unsafe log");
  }
  return fd;
};

const readLog = (fd: number, live: boolean) => {
  const size = fstatSync(fd).size;
  const offset = Math.max(0, size - 32_768);
  const buf = Buffer.alloc(size - offset);
  const bytes = readSync(fd, buf, 0, buf.length, offset);
  const lines = buf.toString("utf8", 0, bytes).split(/\r?\n/);
  if (live) lines.pop();
  const tail = logTail();
  for (const line of lines.slice(offset === 0 ? 0 : 1)) tail.append(line);
  return tail.text();
};

const adoptJob = (request: JobRequest, pid: number, root: string, cwd: string) =>
  Effect.gen(function* () {
    const name = request.logPath;
    if (!name) return yield* Effect.fail(new Error("Missing log"));
    const path = yield* Effect.try(() => inside(root, resolve(cwd, name)));
    const identity = yield* adoptableIdentity(pid, root, request.adoption);
    if (!identity) return yield* Effect.fail(new Error("Unavailable PID"));
    const secrets = request.secrets ?? [];
    const open = Effect.gen(function* () {
      const file = yield* openOutside(
        path,
        {},
        (real) => real === path && isStrictlyInside(root, real),
        { regularFile: true },
      );
      yield* refuseSecretNow(file, path, secrets);
      const stat = yield* Effect.tryPromise(() => file.stat({ bigint: true }));
      if (stat.nlink !== 1n || Number(stat.uid) !== process.getuid?.())
        return yield* Effect.fail(new Error("Unsafe log"));
      return { file, stat };
    });
    const { stat } = yield* Effect.scoped(open);
    const read = (live: boolean) =>
      open.pipe(
        Effect.flatMap(({ file, stat: now }) =>
          Effect.try(() =>
            stat.dev === now.dev && stat.ino === now.ino ? readLog(file.fd, live) : "",
          ),
        ),
        Effect.scoped,
        Effect.orElseSucceed(() => ""),
      );
    return {
      pid,
      updates: adoptedLog(path, read(true)),
      ended: Effect.gen(function* () {
        yield* waitForPidLoss(pid, identity);
        return { state: "lost" as const, tail: yield* read(false) };
      }),
    };
  });

export const startProcess = (request: JobRequest): Effect.Effect<JobProcess, unknown> =>
  Effect.gen(function* () {
    const root = yield* Effect.try(() => realPathSync(request.root));
    const secrets = realSecretPaths(request.secrets ?? []);
    const cwd = yield* Effect.try(() =>
      inside(root, realPathSync(resolve(root, request.cwd ?? "."))),
    );
    if (
      insideSecret(cwd, secrets) ||
      (request.logPath !== undefined &&
        !/^[\w-][\w.-]*\.(log|txt|out)$/i.test(basename(request.logPath)))
    )
      return yield* Effect.fail(new Error("Unsafe job path"));
    if (request.pid !== undefined) return yield* adoptJob(request, request.pid, root, cwd);
    return yield* Effect.try(() => {
      if (!request.command?.trim()) throw new Error("Missing command");
      const fd =
        request.logPath === undefined ? undefined : openLog(root, cwd, request.logPath, secrets);
      const tail = logTail();
      const network = networkEnvironment();
      const { HOME, PATH, LANG, TMPDIR, USER } = process.env;
      let closed = false;
      const close = () => {
        if (closed || fd === undefined) return;
        closed = true;
        closeSync(fd);
      };
      try {
        const child = spawn("/bin/sh", ["-c", request.command], {
          cwd,
          env: { ...network, HOME, PATH: request.loginPath ?? PATH, LANG, TMPDIR, USER },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const live = liveLog(tail);
        const flushOut = collect(child.stdout, live.append, network, fd);
        const flushErr = collect(child.stderr, live.append, network, fd);
        const result = new Promise<JobEnd>((done) => {
          child.once("error", () => done({ state: "lost", tail: tail.text() }));
          let drain: NodeJS.Timeout | undefined;
          child.once("exit", () => {
            drain = setTimeout(() => {
              child.stdout.destroy();
              child.stderr.destroy();
            }, 1000);
          });
          child.once("close", (code, signal) => {
            clearTimeout(drain);
            flushOut();
            flushErr();
            close();
            done({
              state: "exited",
              tail: tail.text(),
              ...(code === null ? {} : { code }),
              ...(signal === null ? {} : { signal }),
            });
          });
        });
        if (child.pid === undefined) throw new Error("No process");
        return { pid: child.pid, updates: live.updates, ended: Effect.promise(() => result) };
      } catch (error) {
        close();
        throw error;
      }
    });
  });
