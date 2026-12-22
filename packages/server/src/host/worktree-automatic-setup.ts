/** Longest an install Gram chose by itself may hold up a worker's first turn. */
export const AUTOMATIC_SETUP_TIMEOUT_MS = 10 * 60_000;

export interface AutomaticSetup {
  /** The committed lockfile the install follows, or several joined with a plus sign. */
  readonly path: string;
  readonly script: string;
}

const NPM_LOCKFILES = ["npm-shrinkwrap.json", "package-lock.json"];

const javascriptInstalls = (files: ReadonlySet<string>): readonly (readonly [string, string])[] => {
  if (!files.has("package.json")) return [];
  const npm = NPM_LOCKFILES.find((name) => files.has(name));
  const bun = ["bun.lock", "bun.lockb"].find((name) => files.has(name));
  return [
    ...(bun === undefined ? [] : [[bun, "bun install --frozen-lockfile"] as const]),
    ...(files.has("pnpm-lock.yaml")
      ? [["pnpm-lock.yaml", "pnpm install --frozen-lockfile"] as const]
      : []),
    ...(files.has("yarn.lock")
      ? [
          [
            "yarn.lock",
            files.has(".yarnrc.yml")
              ? "yarn install --immutable"
              : "yarn install --frozen-lockfile",
          ] as const,
        ]
      : []),
    ...(npm === undefined ? [] : [[npm, "npm ci"] as const]),
  ];
};

/**
 * The locked installs a repository's root lockfiles name, for a repository that commits no setup
 * hook. A root with lockfiles of two JavaScript package managers says nothing about which is
 * current, so neither runs.
 */
export const automaticSetupFor = (rootFiles: Iterable<string>): AutomaticSetup | undefined => {
  const files = new Set(rootFiles);
  const javascript = javascriptInstalls(files);
  const installs = [
    ...(javascript.length === 1 ? javascript : []),
    ...(files.has("uv.lock") && files.has("pyproject.toml")
      ? [["uv.lock", "uv sync --frozen"] as const]
      : []),
    ...(files.has("Cargo.lock") && files.has("Cargo.toml")
      ? [["Cargo.lock", "cargo fetch --locked"] as const]
      : []),
    ...(files.has("go.sum") && files.has("go.mod") ? [["go.sum", "go mod download"] as const] : []),
  ];
  if (installs.length === 0) return undefined;
  return {
    path: installs.map(([lockfile]) => lockfile).join(" + "),
    script: ["#!/bin/sh", "set -e", ...installs.map(([, command]) => command), ""].join("\n"),
  };
};

const PROXY_VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"].flatMap((name) => [
  name,
  name.toLowerCase(),
]);
const PLAIN_VARIABLES = [
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "RUSTUP_HOME",
  "CARGO_HOME",
];

const withoutCredentials = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.username === "" && url.password === "";
  } catch {
    return false;
  }
};

/**
 * What a hosted machine's installs need to reach its package registries and toolchains: its proxy,
 * its certificate files and its Rust folders. A proxy address that carries a sign-in is left out.
 */
export const hostedToolVariables = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    [
      ...PROXY_VARIABLES.map((name) => [name, env[name]] as const).filter(
        ([, value]) => value !== undefined && withoutCredentials(value),
      ),
      ...PLAIN_VARIABLES.map((name) => [name, env[name]] as const),
    ].flatMap(([name, value]) => (value === undefined || value === "" ? [] : [[name, value]])),
  );
