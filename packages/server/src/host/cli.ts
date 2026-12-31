import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { fieldsOf, type HostId, HostId as HostIdSchema } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { remoteOrigin } from "../http/remote-access.ts";
import { dialForever } from "./dial.ts";
import {
  ensureHostHome,
  forgetJoined,
  type HostConfig,
  hostDialToken,
  hostHome,
  readHostConfig,
  readHostKey,
  renewDiskId,
  writeJoined,
} from "./host-config.ts";
import {
  fingerprintOf,
  generateHostKey,
  HOST_JOIN_PATH,
  hostIdOf,
  privateKeyFrom,
  publicKeyText,
} from "./machine-keys.ts";
import { HOST_NAME, namesThisMachine } from "./paired-machines.ts";
import { provisionedOrigin } from "./provisioned.ts";
import { HOST_COMMANDS_ENV, hostCommandsFrom } from "./commands-none.ts";
import type { HostService } from "./protocol.ts";
import {
  installService,
  restartService,
  serviceCommand,
  serviceFile,
  servicePlatform,
  serviceRunning,
  uninstallService,
} from "./service.ts";
import { createPublicKey } from "node:crypto";
import { recoverHere, superviseHere } from "./self-update-host.ts";

const USAGE = `gram-host: run this machine's work for a Gram on another machine, over Tailscale.

  gram-host join [--name <name>] [--no-service]
      Join the Gram that made a join link (Settings → Machines → Add a machine), pasted when
      asked or piped in, and run as a background service. Confirm the fingerprint it prints
      on that machine. The link can also follow \`join\`, but then it lands in shell history.
  gram-host provision --origin <https://address> [--name <name>]
      For a host that a control plane starts, not a person: make this host's key and keep the
      address it will dial, then print its public key as JSON for the control plane to register.
      Nothing is sent anywhere. Run again, it prints the same key. Then: gram-host run.
  gram-host run          Dial the main Gram and serve it, in the foreground.
  gram-host service install | uninstall | status
  gram-host status       What this machine joined, its fingerprint and the service's state.
  gram-host leave [--no-service]
      Stop the service and forget the join, its key and any Claude token. With --no-service, for
      a machine that joined with --no-service, it forgets them without stopping a service.
  gram-host new-disk
      For a disk the main Gram refuses as one this machine was replaced from: say a disk it hasn't
      seen, so this one is the machine again, with the same id and threads. The service restarts;
      restart a gram-host run yourself. Gram puts back and checks its folders before any opens.

GRAM_HOST_HOME sets the folder the host keeps its join and key in, and GRAM_HOST_REPOS the one
it clones repositories into for the workers placed on it (by default, repos in GRAM_HOST_HOME).
GRAM_HOST_DIAL_TOKEN_FILE names a file whose token every dial of gram-host run carries, for
whatever launched the host to tell its hosts apart by. GRAM_HOST_AGENTS (such as claude, or
claude,codex) limits gram-host run to those agents: it starts no other agent's CLI.
GRAM_HOST_COMMANDS=none makes gram-host run a host that runs no commands, for a machine whose
threads don't belong together: whatever the main Gram asks, it opens no terminal and runs no job,
dev server, check, hook or repository setup, and it takes only threads whose profile says they run
no commands, and side chats, which only read. Any other value stops it from starting.`;

/** A join link's origin and code, or why it isn't one. */
export const parseJoinLink = (
  link: string,
): { readonly origin: string; readonly code: string } | { readonly error: string } => {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return { error: "That isn't a join link." };
  }
  const code = new URLSearchParams(url.hash.slice(1)).get("code");
  if (url.pathname !== HOST_JOIN_PATH || code === null || !/^[a-f0-9]{64}$/.test(code))
    return { error: "That isn't a join link. Make one in Settings → Machines on the main Gram." };
  try {
    const origin = remoteOrigin(url.origin);
    return origin === undefined ? { error: "That isn't a join link." } : { origin, code };
  } catch {
    return { error: "A join link must be the main Gram's https://….ts.net address." };
  }
};

/** The name a machine joins with by default: its host name, cut to what the main Gram accepts. */
export const defaultName = (raw = hostname()): string => {
  const name = raw
    .replace(/\.local$/, "")
    .replace(/[^\p{L}\p{N} ._'-]/gu, "-")
    .slice(0, 64);
  return name === "" ? "machine" : name;
};

const readLine = (prompt: string) =>
  Effect.callback<string | undefined>((resume) => {
    const lines = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });
    if (process.stdin.isTTY) process.stdout.write(prompt);
    let done = false;
    lines.once("line", (line) => {
      done = true;
      lines.close();
      resume(Effect.succeed(line.trim()));
    });
    lines.once("close", () => {
      if (!done) resume(Effect.succeed(undefined));
    });
    return Effect.sync(() => lines.close());
  });

const flag = (args: ReadonlyArray<string>, name: string) => args.includes(name);
const option = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};

const say = (text: string) => Effect.sync(() => process.stdout.write(`${text}\n`));
const fail = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(`gram-host: ${text}\n`);
    process.exitCode = 1;
  });

const install = (home: string) =>
  Effect.gen(function* () {
    const platform = servicePlatform();
    if (platform === undefined)
      return yield* fail(
        "A background service is only made on macOS and Linux; use `gram-host run`.",
      );
    const exit = yield* installService(platform, serviceCommand(home)).pipe(Effect.exit);
    if (exit._tag === "Failure")
      return yield* fail(`The service didn't start: ${String(exit.cause)}`);
    yield* say(`Running as a background service (${exit.value}).`);
    if (platform === "linux")
      yield* say('To keep it running while you\'re logged out: loginctl enable-linger "$USER"');
  });

const join = (args: ReadonlyArray<string>, home: string) =>
  Effect.gen(function* () {
    const link =
      args.find((arg) => !arg.startsWith("--") && arg !== option(args, "--name")) ??
      (yield* readLine("Paste the join link from the main Gram: "));
    if (link === undefined || link === "")
      return yield* fail("Give the join link: gram-host join, then paste it.");
    const parsed = parseJoinLink(link);
    if ("error" in parsed) return yield* fail(parsed.error);
    ensureHostHome(home);
    const existing = readHostConfig(home);
    if (existing !== undefined)
      return yield* fail(
        `This machine already joined ${existing.origin}. Run \`gram-host leave\` first to join another.`,
      );
    const name = option(args, "--name") ?? defaultName();
    const key = generateHostKey();
    const response = yield* Effect.tryPromise(() =>
      fetch(`${parsed.origin}${HOST_JOIN_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: parsed.code,
          name,
          platform: process.platform,
          publicKey: key.publicKey,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      }),
    ).pipe(Effect.option);
    if (response._tag === "None")
      return yield* fail(`Couldn't reach ${parsed.origin}. Is Tailscale on here and there?`);
    const text = yield* Effect.promise(() => response.value.text().catch(() => ""));
    if (!response.value.ok)
      return yield* fail(`The main Gram refused the join: ${text.slice(0, 200)}`);
    let hostId: string | undefined;
    try {
      const given = fieldsOf(JSON.parse(text)).get("hostId");
      hostId = typeof given === "string" ? given : undefined;
    } catch {
      hostId = undefined;
    }
    if (hostId !== hostIdOf(key.publicKey))
      return yield* fail("The main Gram answered with another machine's id; nothing was kept.");
    const config: HostConfig = { version: 1, origin: parsed.origin, hostId, name };
    writeJoined(home, config, key.privateKeyPem);
    yield* say(`Joined ${parsed.origin} as "${name}".`);
    yield* say(`Fingerprint: ${fingerprintOf(key.publicKey)}`);
    yield* say("Confirm this fingerprint on the main Gram before it gives this machine work.");
    if (!flag(args, "--no-service")) yield* install(home);
  });

/** What `gram-host provision` prints: what a control plane registers this host with. */
export interface ProvisionedHost {
  readonly hostId: string;
  readonly name: string;
  readonly platform: string;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly origin: string;
}

const keptKey = (home: string): ReturnType<typeof generateHostKey> | undefined => {
  const privateKeyPem = readHostKey(home);
  if (privateKeyPem === undefined) return undefined;
  return {
    privateKeyPem,
    publicKey: publicKeyText(createPublicKey(privateKeyFrom(privateKeyPem))),
  };
};

const describeHost = (config: HostConfig, publicKey: string): ProvisionedHost => ({
  hostId: config.hostId,
  name: config.name,
  platform: process.platform,
  publicKey,
  fingerprint: fingerprintOf(publicKey),
  origin: config.origin,
});

/**
 * Makes this host's key and keeps the address it will dial, without a join link and without
 * reaching that address: the control plane that starts the host registers the public key printed
 * here, and the main Gram takes its dials from then on. The private key never leaves `home`. A
 * host already provisioned for the same address answers with the key it has, and so does a home
 * left with its key but no config, since a new key would be another machine; one that joined
 * with a link, or was provisioned for another address, is refused until it leaves.
 */
export const provisionHere = (
  home: string,
  given: { readonly origin: string; readonly name?: string | undefined },
): ProvisionedHost => {
  const origin = provisionedOrigin(given.origin);
  ensureHostHome(home);
  const existing = readHostConfig(home);
  if (existing !== undefined) {
    if (existing.provisioned !== true)
      throw new Error(
        `This machine already joined ${existing.origin}. Run \`gram-host leave\` first.`,
      );
    if (existing.origin !== origin || (given.name !== undefined && given.name !== existing.name))
      throw new Error(
        `This host is already provisioned for ${existing.origin} as "${existing.name}". Run \`gram-host leave --no-service\` first to change that.`,
      );
    const found = joined(home);
    if (found === undefined) throw new Error(`The host key is missing from ${home}.`);
    return describeHost(found.config, found.publicKey);
  }
  const name = given.name ?? defaultName();
  if (!HOST_NAME.test(name) || namesThisMachine(name))
    throw new Error("That name isn't one a host can have.");
  const key = keptKey(home) ?? generateHostKey();
  const config: HostConfig = {
    version: 1,
    origin,
    hostId: hostIdOf(key.publicKey),
    name,
    provisioned: true,
  };
  writeJoined(home, config, key.privateKeyPem);
  return describeHost(config, key.publicKey);
};

const provision = (args: ReadonlyArray<string>, home: string) =>
  Effect.gen(function* () {
    const origin = option(args, "--origin");
    if (origin === undefined || origin.startsWith("--"))
      return yield* fail("Give the address to dial: gram-host provision --origin https://….");
    const made = provisionHere(home, { origin, name: option(args, "--name") });
    yield* say(JSON.stringify(made));
  });

const joined = (home: string) => {
  const config = readHostConfig(home);
  const pem = readHostKey(home);
  if (config === undefined || pem === undefined) return undefined;
  const key = privateKeyFrom(pem);
  const publicKey = publicKeyText(createPublicKey(key));
  if (hostIdOf(publicKey) !== config.hostId)
    throw new Error(`The key in ${home} isn't the one this machine joined with.`);
  if (config.provisioned === true) provisionedOrigin(config.origin);
  return { config, key, publicKey };
};

/**
 * Whether `home` still holds the join `config` names: the same Gram and the same machine id. A
 * `gram-host leave` forgets it, and a host running in a terminal of its own, which `leave` doesn't
 * stop, then stops dialling. A file that can't be read just now counts as still there.
 */
export const stillJoined =
  (home: string, config: { readonly origin: string; readonly hostId: string }) => () => {
    try {
      const now = readHostConfig(home);
      return now !== undefined && now.origin === config.origin && now.hostId === config.hostId;
    } catch {
      return true;
    }
  };

/**
 * Leaves the Gram this machine joined: stops its service (`stopService`), then forgets the join
 * and its key. When the service may still be running, the join is kept, so the machine still has
 * what it needs to stop it, and nothing claims it left.
 */
export const leave = (home: string, stopService: Effect.Effect<void, Error> | undefined) =>
  (stopService ?? Effect.void).pipe(
    Effect.andThen(Effect.sync(() => forgetJoined(home))),
    Effect.andThen(say("Left. Remove this machine on the main Gram too.")),
    Effect.catch((error) =>
      fail(
        `${error.message} This machine is still joined; stop its host, then run \`gram-host leave\` again (with --no-service if no service was ever installed here).`,
      ),
    ),
  );

/**
 * The `gram-host` commands. `service` is what the host serves on each connection, with `layer`
 * the services it runs on, built once for as long as `run` runs.
 */
export const runCli = <R>(
  args: ReadonlyArray<string>,
  host: {
    readonly service: (
      hostId: HostId,
      home: string,
      provisioned: boolean,
    ) => Effect.Effect<HostService, never, Scope.Scope | R>;
    readonly layer: Layer.Layer<R>;
    /** The release this host runs, for recovering an unfinished update. */
    readonly release?: string | undefined;
  },
): Effect.Effect<void> =>
  Effect.suspend((): Effect.Effect<void> => {
    const home = hostHome();
    const [command, ...rest] = args;
    switch (command) {
      case "join":
        return join(rest, home);
      case "provision":
        return provision(rest, home);
      case "run": {
        const found = joined(home);
        if (found === undefined) return fail("This machine hasn't joined a Gram: gram-host join.");
        const commands = hostCommandsFrom(process.env[HOST_COMMANDS_ENV]);
        if ("error" in commands) return fail(commands.error);
        const dialToken = hostDialToken();
        return Effect.forkScoped(recoverHere(home, host.release)).pipe(
          Effect.andThen(
            dialForever(
              {
                origin: found.config.origin,
                hostId: found.config.hostId,
                key: found.key,
                joined: stillJoined(home, found.config),
                ...(dialToken === undefined ? {} : { dialToken }),
              },
              host.service(
                HostIdSchema.make(found.config.hostId),
                home,
                found.config.provisioned === true,
              ),
            ),
          ),
          Effect.scoped,
          Effect.provide(host.layer),
        );
      }
      case "service": {
        const platform = servicePlatform();
        if (platform === undefined) return fail("Services are made on macOS and Linux only.");
        switch (rest[0]) {
          case "install":
            return joined(home) === undefined
              ? fail("Join a Gram first: gram-host join.")
              : install(home);
          case "uninstall":
            return uninstallService(platform).pipe(
              Effect.andThen(say("The background service is removed.")),
              Effect.catch((error) => fail(error.message)),
            );
          case "status":
            return serviceRunning(platform).pipe(
              Effect.flatMap((running) =>
                say(running ? `Running (${serviceFile(platform)}).` : "Not running."),
              ),
            );
          default:
            return fail("gram-host service install | uninstall | status");
        }
      }
      case "status":
        return Effect.gen(function* () {
          const found = joined(home);
          if (found === undefined) return yield* say("Not joined to a Gram.");
          yield* say(`Joined ${found.config.origin} as "${found.config.name}".`);
          yield* say(`Fingerprint: ${fingerprintOf(found.publicKey)}`);
          const platform = servicePlatform();
          if (platform !== undefined)
            yield* say(
              (yield* serviceRunning(platform)) ? "Service: running." : "Service: not running.",
            );
        });
      case "update-supervise":
        return superviseHere(home, rest);
      case "new-disk":
        return Effect.gen(function* () {
          if (joined(home) === undefined)
            return yield* fail("This machine hasn't joined a Gram: gram-host join.");
          renewDiskId(home);
          yield* say(
            "This disk has a new id: the main Gram takes it as the machine on a new disk, and checks its folders before any thread opens there. The disk it ran on until now is refused from then on.",
          );
          const platform = servicePlatform();
          if (platform !== undefined && (yield* serviceRunning(platform)) === true)
            return yield* restartService(platform).pipe(
              Effect.andThen(say("The service restarted on this disk.")),
              Effect.catch((error) => fail(`The service didn't restart: ${error.message}`)),
            );
          yield* say("Start the host again (gram-host run) for it to dial in on this disk.");
        });
      case "leave": {
        const platform = servicePlatform();
        return leave(
          home,
          platform === undefined || flag(rest, "--no-service")
            ? undefined
            : uninstallService(platform),
        );
      }
      default:
        return say(USAGE);
    }
  }).pipe(
    Effect.catchDefect((defect) => fail(defect instanceof Error ? defect.message : String(defect))),
  );
