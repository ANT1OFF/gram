import {
  featureAvailable,
  featureRefusal,
  InvalidState,
  type RuntimeFeatureId,
} from "@gram/contracts";
import { SINK_MESSAGE_EVENT_MAX_BYTES } from "@gram/contracts/server";
import { isAbsolute } from "node:path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { embedFromEnv, scrubEmbedSecrets, type EmbedConfigShape } from "./embedding/config.ts";
import { frontedIdentityFrom, type FrontedIdentityConfig } from "./http/fronted-identity.ts";
import { remoteOrigin } from "./http/remote-access.ts";
import { type ProvisionedHostsConfig, provisionedHostsFrom } from "./host/provisioned.ts";
import { defaultDataDir } from "./logging/data-dir.ts";
import { secretPathsFrom } from "./fs/secret-paths.ts";

/** An endpoint outside the server that an embedding deployment points it at. */
export interface EndpointConfig {
  /** An `http:` or `https:` URL. */
  readonly url: string;
  /** Sent as `Authorization: Bearer`; never logged. */
  readonly token?: string;
  /**
   * A file holding the token, read on each call: for a token that is replaced while the server
   * runs, such as a projected service account token. Never with `token`.
   */
  readonly tokenFile?: string;
}

/** `url` as an endpoint, or `undefined` for anything but a whole `http(s)` URL without credentials. */
export const endpointFrom = (
  url: string | undefined,
  token: string | undefined,
): EndpointConfig | undefined => {
  if (url === undefined || url.trim() === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username !== "" || parsed.password !== "") return undefined;
  if (parsed.hash !== "") return undefined;
  if (token && !/^[\x21-\x7e]+$/.test(token)) return undefined;
  return { url: parsed.toString(), ...(token ? { token } : {}) };
};

/** An endpoint that was configured but can't be used, which is not the same as none. */
export const ENDPOINT_UNUSABLE = "unusable";
export type EndpointSetting = EndpointConfig | typeof ENDPOINT_UNUSABLE;

/** The endpoint tokens taken out of the server's environment once read (`fromEnv`). */
export const ENDPOINT_TOKEN_VARIABLES = [
  "GRAM_DECISION_HOOK_TOKEN",
  "GRAM_EVENT_SINK_TOKEN",
  "GRAM_GITHUB_ROUTE_TOKEN",
  "GRAM_STORE_TOKEN",
] as const;

/** `endpointFrom`, telling a URL that was given and can't be used from one that wasn't given. */
export const endpointSetting = (
  url: string | undefined,
  token: string | undefined,
  tokenFile?: string,
): EndpointSetting | undefined => {
  if (url === undefined || url.trim() === "") return undefined;
  const file = tokenFile?.trim() ?? "";
  if (file === "") return endpointFrom(url, token) ?? ENDPOINT_UNUSABLE;
  if (token || !isAbsolute(file)) return ENDPOINT_UNUSABLE;
  const endpoint = endpointFrom(url, undefined);
  return endpoint === undefined ? ENDPOINT_UNUSABLE : { ...endpoint, tokenFile: file };
};

export interface ServerConfigShape {
  /** Directory holding the database (`DATABASE_FILE`) and logs. */
  readonly dataDir: string;
  /** Overrides `<dataDir>/gram-v1.db`; `:memory:` in tests. */
  readonly databaseFile?: string;
  /** `0` picks a free port. */
  readonly port: number;
  /**
   * The address the server listens on: loopback, unless it runs in a container
   * (`GRAM_CONTAINER=1`), where `GRAM_LISTEN_HOST=0.0.0.0` lets the container's port mapping reach
   * it. Requests still need a loopback `Host` and the launch cookie either way.
   */
  readonly listenHost?: string;
  /** Built web app to serve; absent in dev, where Vite serves the renderer. */
  readonly webRoot: string | undefined;
  /** Extra `Origin`s allowed past the loopback allowlist (dev tooling only). */
  readonly extraOrigins: ReadonlyArray<string>;
  /** Explicit HTTPS Tailscale Serve origin; absent keeps remote access disabled. */
  readonly remoteOrigin?: string;
  /**
   * The listener provisioned hosts dial over TLS (`host/provisioned.ts`); absent, as it is unless
   * its environment is set, there is none and no host can be provisioned.
   */
  readonly provisionedHosts?: ProvisionedHostsConfig;
  /**
   * Sign-in by a fronting proxy's signed statements (`http/fronted-identity.ts`), as the
   * environment configures it; used only while the hosted features setting is on.
   */
  readonly frontedIdentity?: FrontedIdentityConfig;
  /** Overrides the `agents.idleEvictMinutes` setting when set. */
  readonly idleEvictAfter: Duration.Duration | undefined;
  readonly interruptWatchdog: Duration.Duration;
  /**
   * How long a session waits for a joined machine being replaced to come back
   * (`GRAM_MACHINE_MOVE_MINUTES`, 1 to 240); 20 minutes when absent.
   */
  readonly machineMoveWithin?: Duration.Duration;
  /** How long an agent may retry one turn before it is stopped; 10 minutes when absent. */
  readonly retryDeadline?: Duration.Duration | undefined;
  /** The app version: Electron's `app.getVersion()` in the desktop shell. */
  readonly appVersion?: string;
  /**
   * Which build of it runs: the source commit a packaged build was made from, or `dev` for one run
   * from source (`GRAM_APP_BUILD`, set by the desktop shell).
   */
  readonly appBuild?: string;
  /**
   * Set under the desktop shell, which opens links itself after its own link dialog, so
   * `app.openExternal` refuses rather than open a link past that question.
   */
  readonly shellOpensLinks?: boolean;
  /**
   * The echo fake agent replaces real agents (`GRAM_FAKE_AGENT=1`). The desktop shell withholds the
   * variable from a packaged build (`apps/desktop/src/main/server-env.ts`).
   */
  readonly fakeAgent?: boolean;
  /**
   * How long wake reasons collect before an orchestrator gets its digest; a minute when absent.
   * `GRAM_ORCHESTRATION_DEBOUNCE_MS` shortens it so the e2e flows don't wait it out.
   */
  readonly orchestrationDebounce?: Duration.Duration;
  /**
   * `GRAM_EMBEDDING`: `1` turns the hosted features setting (`hosting.enabled`) on when the
   * server starts and `0` turns it off, for a server with no window to change it in. Absent leaves
   * the stored setting as it is.
   */
  readonly embedding?: boolean;
  /**
   * The outside services an embedding deployment configured (`embedding/config.ts`). Inert until
   * the hosted features setting is on.
   */
  readonly embed?: EmbedConfigShape;
  /**
   * `GRAM_HEADLESS=1`: a control plane with no agent host of its own. Every session, an
   * orchestrator's included, runs on a joined machine, and nothing is started on this one: no
   * agent, no terminal, no worktree. One of the hosted features, so the server refuses to start
   * this way unless they are on (`host/headless.ts`).
   */
  readonly headless?: boolean;
  /** How long a session waits for its machine to dial in (`WAKE_WAIT_MS`); only tests set it. */
  readonly machineWaitMs?: number;
  /**
   * `GRAM_MERGE_UNAVAILABLE=<why>`: this deployment can't merge a pull request (an embedder whose
   * GitHub route refuses merges). Agents aren't offered merging, and the merge tools refuse up
   * front with the reason, so the pull request is left for a person. Absent: merging as usual.
   */
  readonly mergeUnavailable?: string;
  /**
   * `GRAM_SPEND_CAP_URL=<http(s) URL>`: where this deployment raises the spend cap that refused a
   * thread's model call (`isSpendCap`), `$threadId` standing for the thread's id. A thread stopped by
   * it links there as Raise cap and puts one action on its Waiting on you. Absent, or not an
   * http(s) URL: the cap's own words alone.
   */
  readonly spendCapUrl?: string;
  /**
   * `GRAM_THREAD_PORT_URL=<http(s) URL>`: where this deployment opens a port of a thread's machine
   * (`ports/thread-ports-route.ts`) in a browser, `$port` standing for the port and `$threadHex`
   * for the thread's id without its dashes. Threads on a machine are told their own
   * (`ports/link-note.ts`). Absent, or without either: they are told of none.
   */
  readonly threadPortUrl?: string;
  /**
   * Asked before each outward action (`embedding/decision-hook.ts`): `GRAM_DECISION_HOOK_URL`,
   * with `GRAM_DECISION_HOOK_TOKEN`. Absent, nothing is asked. Given but unusable, everything
   * the hook would be asked about is refused: a mistyped URL must not turn the hook off.
   */
  readonly decisionHook?: EndpointSetting;
  /**
   * Where a headless control plane's `gh` reaches GitHub (`GRAM_GITHUB_ROUTE_URL`, with
   * `GRAM_GITHUB_ROUTE_TOKEN` or `GRAM_GITHUB_ROUTE_TOKEN_FILE`): see `embedding/github-relay.ts`.
   */
  readonly githubRoute?: EndpointSetting;
  /**
   * Holds the server's state in place of the data directory's database (`persistence/kept-store.ts`):
   * `GRAM_STORE_URL`, with `GRAM_STORE_TOKEN` or `GRAM_STORE_TOKEN_FILE`. Unusable, the server
   * doesn't start.
   */
  readonly store?: EndpointSetting;
  /**
   * Sent what happens, in order (`embedding/event-sink.ts`): `GRAM_EVENT_SINK_URL`, with
   * `GRAM_EVENT_SINK_TOKEN`. Absent or unusable, nothing is recorded or sent.
   */
  readonly eventSink?: EndpointSetting;
  /**
   * The sink is sent each thread's messages too, as `message` events
   * (`GRAM_EVENT_SINK_MESSAGES=1`). Nothing without `eventSink`.
   */
  readonly eventSinkMessages?: boolean;
  /**
   * The most one of those events is, in bytes of its JSON (`GRAM_EVENT_SINK_MESSAGE_MAX_BYTES`), for
   * a receiver that takes more than `SINK_MESSAGE_EVENT_MAX_BYTES`. When it is raised, what was cut
   * to fit before is sent again, whole.
   */
  readonly eventSinkMessageMaxBytes?: number;
  /**
   * Where a running turn's text is sent while somebody follows it (`embedding/live-text.ts`):
   * `GRAM_EVENT_SINK_LIVE_URL`, with the sink's token. Nothing without `eventSink`.
   */
  readonly liveText?: EndpointConfig;
  /**
   * The sink's receiver tells the people an ask waits on of it itself, as a notification of its
   * own (`GRAM_ASKS_NOTIFY_PEOPLE=1`): an orchestrator's `notify_user` that only repeats a worker's
   * open card is dropped (`embedding/ask-notices.ts`). Nothing without `eventSink`.
   */
  readonly asksNotifyPeople?: boolean;
  /**
   * `GRAM_CONTINUE_CUT_TURNS=1`: a turn that a restart of this server cut off is carried on at the
   * next start, whichever thread it ran in, for a deployment whose threads run with nobody watching
   * (`orchestration/service/cut-threads.ts`). Workers follow it unless Resume workers on restart
   * was set either way. Inert until the hosted features setting is on.
   */
  readonly continueCutTurns?: boolean;
  /**
   * Where the deployment keeps its secrets (`fs/secret-paths.ts`): files and folders no preview or
   * file read opens, whatever a thread's messages say. Absent, none beyond `isCredentialPath`.
   */
  readonly secretPaths?: ReadonlyArray<string>;
}

/**
 * The running app as an orchestrator is shown it, `0.4.0 (1a2b3c4)` or `0.4.0 (dev)`, so it can tell
 * whether a merged fix is live yet; undefined when the version isn't known.
 */
export const appLabelOf = (
  config: Pick<ServerConfigShape, "appVersion" | "appBuild">,
): string | undefined =>
  config.appVersion === undefined
    ? undefined
    : `${config.appVersion}${config.appBuild === undefined ? "" : ` (${config.appBuild.slice(0, 7)})`}`;

/**
 * Whether a platform runs this server for the people signed in to it. Its own setup and faults are
 * then the platform's, so agents aren't offered tools for them: nobody here could approve the card.
 */
export const runByPlatform = (
  config: Pick<ServerConfigShape, "embedding" | "headless"> | undefined,
): boolean => config?.embedding === true && config.headless === true;

/** Refuses an unavailable app feature even when a caller bypasses the UI's visibility gate. */
export const refuseUnavailable = (feature: RuntimeFeatureId): Effect.Effect<void, InvalidState> =>
  featureAvailable(feature, {})
    ? Effect.void
    : Effect.fail(new InvalidState({ message: featureRefusal(feature) }));

/** Loopback, the only address a server outside a container listens on. */
/** `GRAM_SPEND_CAP_URL` as `ServerConfigShape.spendCapUrl` takes it: an http(s) URL, or nothing. */
export const spendCapUrlOf = (value: string | undefined): string | undefined => {
  const url = value?.trim();
  return url !== undefined && url.length <= 1000 && /^https?:\/\/\S+$/.test(url) ? url : undefined;
};

const threadPortUrlOf = (value: string | undefined): string | undefined => {
  const url = value?.trim();
  return url !== undefined &&
    url.length <= 1000 &&
    /^https?:\/\/[^\s`]+$/.test(url) &&
    url.includes("$port") &&
    url.includes("$threadHex")
    ? url
    : undefined;
};

export const LOOPBACK_HOST = "127.0.0.1";

/**
 * `GRAM_LISTEN_HOST`, honoured only inside a container (`GRAM_CONTAINER=1`, which the image sets)
 * and only as all interfaces, which the container's own network keeps off the machine's: a port
 * mapped to the host's loopback is the only way in. Anywhere else, or any other value, listens on
 * loopback.
 */
export const listenHostFrom = (env: Record<string, string | undefined>): string | undefined =>
  env["GRAM_CONTAINER"] === "1" && env["GRAM_LISTEN_HOST"] === "0.0.0.0" ? "0.0.0.0" : undefined;

export class ServerConfig extends Context.Service<ServerConfig, ServerConfigShape>()(
  "@gram/server/ServerConfig",
) {
  static readonly layer = (config: ServerConfigShape): Layer.Layer<ServerConfig> =>
    Layer.succeed(ServerConfig, config);

  /** Reads `GRAM_*` overrides from the environment. */
  static readonly fromEnv = (
    env: Record<string, string | undefined> = process.env,
  ): ServerConfigShape => {
    const port = Number.parseInt(env["GRAM_PORT"] ?? "0", 10);
    const evictMinutes = env["GRAM_IDLE_EVICT_MINUTES"];
    const appVersion = env["GRAM_APP_VERSION"] || env["npm_package_version"];
    const appBuild = env["GRAM_APP_BUILD"];
    const debounceMs = Number(env["GRAM_ORCHESTRATION_DEBOUNCE_MS"]);
    const moveMinutes = Number(env["GRAM_MACHINE_MOVE_MINUTES"]);
    const messageMaxBytes = Number(env["GRAM_EVENT_SINK_MESSAGE_MAX_BYTES"]);
    const spendCapUrl = spendCapUrlOf(env["GRAM_SPEND_CAP_URL"]);
    const threadPortUrl = threadPortUrlOf(env["GRAM_THREAD_PORT_URL"]);
    const listenHost = listenHostFrom(env);
    const embed = embedFromEnv(env);
    if (env === process.env) scrubEmbedSecrets(env);
    const provisionedHosts = provisionedHostsFrom(env);
    const dataDir = defaultDataDir(env);
    const secretPaths = secretPathsFrom(env, dataDir);
    const frontedIdentity = frontedIdentityFrom(env);
    const decisionHook = endpointSetting(
      env["GRAM_DECISION_HOOK_URL"],
      env["GRAM_DECISION_HOOK_TOKEN"],
      env["GRAM_DECISION_HOOK_TOKEN_FILE"],
    );
    const eventSink = endpointSetting(
      env["GRAM_EVENT_SINK_URL"],
      env["GRAM_EVENT_SINK_TOKEN"],
      env["GRAM_EVENT_SINK_TOKEN_FILE"],
    );
    const liveText = endpointSetting(
      env["GRAM_EVENT_SINK_LIVE_URL"],
      env["GRAM_EVENT_SINK_TOKEN"],
      env["GRAM_EVENT_SINK_TOKEN_FILE"],
    );
    const store = endpointSetting(
      env["GRAM_STORE_URL"],
      env["GRAM_STORE_TOKEN"],
      env["GRAM_STORE_TOKEN_FILE"],
    );
    const githubRoute = endpointSetting(
      env["GRAM_GITHUB_ROUTE_URL"],
      env["GRAM_GITHUB_ROUTE_TOKEN"],
      env["GRAM_GITHUB_ROUTE_TOKEN_FILE"],
    );
    if (env === process.env) for (const name of ENDPOINT_TOKEN_VARIABLES) delete env[name];
    return {
      dataDir,
      ...(env["GRAM_REMOTE_ORIGIN"] !== undefined
        ? { remoteOrigin: remoteOrigin(env["GRAM_REMOTE_ORIGIN"])! }
        : {}),
      ...(provisionedHosts === undefined ? {} : { provisionedHosts }),
      port: Number.isInteger(port) && port >= 0 && port < 65536 ? port : 0,
      ...(listenHost === undefined ? {} : { listenHost }),
      ...(frontedIdentity === undefined ? {} : { frontedIdentity }),
      webRoot: env["GRAM_WEB_ROOT"] || undefined,
      extraOrigins: (env["GRAM_ALLOWED_ORIGINS"] ?? "")
        .split(",")
        .map((o) => o.trim())
        .filter((o) => o !== ""),
      idleEvictAfter:
        evictMinutes === undefined ? undefined : Duration.minutes(Number(evictMinutes)),
      interruptWatchdog: Duration.seconds(5),
      ...(appVersion ? { appVersion } : {}),
      ...(appBuild !== undefined && /^(?:[a-f0-9]{40}|dev)$/.test(appBuild) ? { appBuild } : {}),
      ...(env["GRAM_FAKE_AGENT"] === "1" ? { fakeAgent: true } : {}),
      ...(Number.isFinite(debounceMs) && debounceMs > 0
        ? { orchestrationDebounce: Duration.millis(debounceMs) }
        : {}),
      ...(Number.isFinite(moveMinutes) && moveMinutes >= 1 && moveMinutes <= 240
        ? { machineMoveWithin: Duration.minutes(moveMinutes) }
        : {}),
      ...(env["GRAM_HEADLESS"] === "1" ? { headless: true } : {}),
      ...(spendCapUrl === undefined ? {} : { spendCapUrl }),
      ...(threadPortUrl === undefined ? {} : { threadPortUrl }),
      ...(env["GRAM_MERGE_UNAVAILABLE"]?.trim()
        ? { mergeUnavailable: env["GRAM_MERGE_UNAVAILABLE"].trim().slice(0, 300) }
        : {}),
      ...(env["GRAM_EMBEDDING"] === "1"
        ? { embedding: true }
        : env["GRAM_EMBEDDING"] === "0"
          ? { embedding: false }
          : {}),
      ...(embed === undefined ? {} : { embed }),
      ...(decisionHook === undefined ? {} : { decisionHook }),
      ...(githubRoute === undefined ? {} : { githubRoute }),
      ...(eventSink === undefined ? {} : { eventSink }),
      ...(eventSink === undefined || liveText === undefined || liveText === ENDPOINT_UNUSABLE
        ? {}
        : { liveText }),
      ...(store === undefined ? {} : { store }),
      ...(env["GRAM_EVENT_SINK_MESSAGES"] === "1" ? { eventSinkMessages: true } : {}),
      ...(Number.isSafeInteger(messageMaxBytes) && messageMaxBytes > SINK_MESSAGE_EVENT_MAX_BYTES
        ? { eventSinkMessageMaxBytes: messageMaxBytes }
        : {}),
      ...(env["GRAM_ASKS_NOTIFY_PEOPLE"] === "1" ? { asksNotifyPeople: true } : {}),
      ...(env["GRAM_CONTINUE_CUT_TURNS"] === "1" ? { continueCutTurns: true } : {}),
      ...(secretPaths.length === 0 ? {} : { secretPaths }),
    };
  };
}
