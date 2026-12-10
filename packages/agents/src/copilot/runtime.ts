import { RuntimeConnection, type CopilotClientOptions } from "@microsoft/copilot-sdk";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { record } from "../acp/json.ts";

/** The Copilot SDK Gram drives, exactly as `package.json` pins it. */
export const COPILOT_SDK_VERSION = "2.0.10";

/** The runtime that SDK ships, as the runtime reports its own version (`status.get`). */
export const COPILOT_RUNTIME_VERSION = "1.0.123";

/**
 * Credentials the runtime would pick up from its environment before the sign-in Gram's home holds
 * (the SDK's documented order): a GitHub token for git work, the person's `gh` login, or a direct
 * Copilot API token. None reaches it.
 */
export const COPILOT_CREDENTIAL_ENV = [
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_COPILOT_API_TOKEN",
  "COPILOT_API_URL",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GITHUB_PAT",
  "GITHUB_TOKEN_FILE",
] as const;

const GITHUB_ENDPOINTS: ReadonlySet<string> = new Set([
  "GITHUB_API_URL",
  "GITHUB_SERVER_URL",
  "GITHUB_GRAPHQL_URL",
  "GITHUB_HOST",
]);

const CREDENTIALS: ReadonlySet<string> = new Set(COPILOT_CREDENTIAL_ENV);

/**
 * An inherited name the runtime must not see: a credential, a GitHub endpoint or host it might use
 * in place of github.com, any of the CLI's own settings (its home, its runtime path, a default
 * connection or permission mode), or the `gh` config folder, which Gram points at an empty one of
 * its own. The person's proxy and certificate settings (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`,
 * `SSL_CERT_FILE`) are their own network's, and pass.
 */
export const isWithheldFromCopilot = (name: string): boolean =>
  CREDENTIALS.has(name) ||
  GITHUB_ENDPOINTS.has(name) ||
  name.startsWith("COPILOT_") ||
  name.startsWith("GH_") ||
  name.startsWith("GITHUB_COPILOT_") ||
  name.startsWith("GITHUB_MCP_") ||
  name.startsWith("GITHUB_ENTERPRISE_") ||
  /^GITHUB_.*TOKEN$/.test(name);

/** The folders Gram's Copilot runs in: its own home, and an empty `gh` config. */
export interface CopilotHome {
  /** `COPILOT_HOME`: sessions, settings and the sign-in Gram's Copilot keeps. */
  readonly root: string;
  /** `GH_CONFIG_DIR`, left empty so the runtime's `gh auth token` fallback finds no login. */
  readonly ghConfig: string;
  /**
   * Where the runtime keeps the sign-in made in Gram, as plain text once the person agreed to it
   * (the keychain is off). Only the runtime reads it; Gram never opens it.
   */
  readonly credentialFile: string;
  /**
   * Gram's own note of that sign-in, outside the home: the login and host only, never a token.
   * It is what tells Gram there is a sign-in to ask about without starting the runtime.
   */
  readonly signInRecord: string;
}

/** The folder in Gram's data folder that Gram's Copilot runs in as its home. */
export const COPILOT_OWNED_HOME = "copilot-owned-home";

export const copilotHome = (dataDir: string): CopilotHome => {
  const root = join(dataDir, COPILOT_OWNED_HOME);
  return {
    root,
    ghConfig: join(root, "gh-config-none"),
    credentialFile: join(root, "config.json"),
    signInRecord: join(dataDir, "copilot-sign-in.json"),
  };
};

/** Makes the home's folders, readable by the person alone. */
export const prepareCopilotHome = (home: CopilotHome): CopilotHome => {
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  mkdirSync(home.ghConfig, { recursive: true, mode: 0o700 });
  return home;
};

/**
 * The one file the runtime writes outside Gram's Copilot home: a device id in the person's own
 * home, shared with GitHub's other developer tools (seen on macOS and Linux). `undefined` where it
 * hasn't been seen yet.
 */
export const copilotDeviceIdFile = (
  home: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined =>
  platform === "darwin"
    ? join(home, "Library", "Application Support", "Microsoft", "DeveloperTools", "deviceid")
    : platform === "linux"
      ? join(home, ".cache", "Microsoft", "DeveloperTools", "deviceid")
      : undefined;

const setsProxyOrCertificates = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(setsProxyOrCertificates);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, inner]) => /proxy|cert/i.test(key) || setsProxyOrCertificates(inner),
  );
};

const SETTINGS_FILES = ["settings.json", "settings.local.json"] as const;

/**
 * Why no runtime may start in `home`, or `undefined` when it holds only what Gram and the runtime
 * keep. Gram writes none of the runtime's config files, so a `*-config.json` (MCP or LSP servers
 * the runtime would start before Gram can turn them off) or a settings file that sets a proxy or
 * certificates came from something else, and no runtime starts until it is gone. The runtime's
 * own `config.json` holds the sign-in, which Gram never reads.
 */
export const copilotHomeProblem = (home: CopilotHome): string | undefined => {
  const names = existsSync(home.root) ? readdirSync(home.root) : [];
  const foreign = names.find((name) => name.endsWith("-config.json"));
  if (foreign !== undefined)
    return `Gram's Copilot home holds ${join(home.root, foreign)}, which Gram didn't write and Copilot would run from. Remove it to use Copilot.`;
  for (const name of SETTINGS_FILES) {
    if (!names.includes(name)) continue;
    const file = join(home.root, name);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return `Gram's Copilot home holds ${file}, which Copilot can't read. Remove it to use Copilot.`;
    }
    if (setsProxyOrCertificates(parsed))
      return `Gram's Copilot home holds ${file}, which sets a proxy or certificates Gram didn't. Remove it to use Copilot.`;
  }
  return undefined;
};

/**
 * The runtime's environment: the person's, without what `isWithheldFromCopilot` names, in
 * Gram's home, with the keychain off so the runtime can't read or write the sign-in of a `copilot`
 * the person installed themselves. The sign-in then lives in Gram's home, in a file only after the
 * person agreed to it (the runtime's `needs-plaintext-consent` step).
 */
export const copilotRuntimeEnv = (
  inherited: Readonly<Record<string, string | undefined>>,
  home: CopilotHome,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && !isWithheldFromCopilot(name)) env[name] = value;
  }
  env["COPILOT_HOME"] = home.root;
  env["GH_CONFIG_DIR"] = home.ghConfig;
  env["COPILOT_DISABLE_KEYTAR"] = "1";
  return env;
};

const PLATFORM_ARCHES: ReadonlySet<string> = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);

/**
 * The runtime that ships beside the pinned SDK, in its platform package
 * (`@microsoft/copilot-sdk-<platform>`), never a `copilot` on the PATH: the SDK and runtime must
 * match, or the connection's protocol check fails. `undefined`, with why, when this machine has
 * none or it isn't the pinned version: a packaged Gram, whose bundle resolves no packages, has none.
 * musl Linux isn't told apart yet.
 */
export const bundledCopilotRuntime = (
  platform: string = process.platform,
  arch: string = process.arch,
): { readonly path: string } | { readonly missing: string } => {
  const target = `${platform}-${arch}`;
  if (!PLATFORM_ARCHES.has(target)) return { missing: `Copilot has no runtime for ${target}.` };
  let manifest: string;
  try {
    const fromSdk = createRequire(import.meta.resolve("@microsoft/copilot-sdk"));
    manifest = fromSdk.resolve(`@microsoft/copilot-sdk-${target}/package.json`);
  } catch {
    return { missing: `The Copilot runtime for ${target} isn't installed.` };
  }
  const version = record(JSON.parse(readFileSync(manifest, "utf8")))["version"];
  if (version !== COPILOT_SDK_VERSION)
    return { missing: `The Copilot runtime installed isn't the one the SDK is pinned to.` };
  const binary = platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime";
  const path = join(dirname(manifest), "prebuilds", target, binary);
  return existsSync(path) ? { path } : { missing: "The Copilot runtime's files are missing." };
};

export interface CopilotLaunch {
  /** The runtime to spawn: `bundledCopilotRuntime`, or a fake one in tests (a `.js` runs on node). */
  readonly runtimePath: string;
  readonly home: CopilotHome;
  /** The person's environment, before `copilotRuntimeEnv` takes out what it withholds. */
  readonly inheritedEnv: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
}

/**
 * How a Copilot client starts its runtime: a child process of its own over stdio, never in Gram's
 * process (the SDK's default, where a runtime crash takes the app down), in Gram's home, signed in
 * only as that home's sign-in or not at all.
 */
export const copilotClientOptions = (launch: CopilotLaunch): CopilotClientOptions => ({
  mode: "coding-agent",
  runtime: RuntimeConnection.forSpawnedStdio({
    path: launch.runtimePath,
    env: copilotRuntimeEnv(launch.inheritedEnv, launch.home),
    workingDirectory: launch.cwd,
    baseDirectory: launch.home.root,
  }),
  github: { useLoggedInUser: true },
  observability: { logLevel: "error" },
});
