const CREDENTIAL_NAMES = new Set([
  ".npmrc",
  ".yarnrc.yml",
  ".pypirc",
  ".netrc",
  "_netrc",
  ".pgpass",
  ".git-credentials",
  ".dockercfg",
  ".htpasswd",
  ".boto",
  ".s3cfg",
  ".vault-token",
  ".terraformrc",
  "credentials.tfrc.json",
  ".credentials.json",
  "antigravity-oauth-token",
  "antigravity-oauth-token-unified",
  "antigravity-oauth-token-unified-session",
  "credentials",
  "credentials.json",
  "secret.json",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.toml",
]);

const CREDENTIAL_EXTENSIONS = new Set([
  "pem",
  "key",
  "p12",
  "pfx",
  "jks",
  "keystore",
  "ppk",
  "gpg",
  "kdbx",
  "keychain",
  "keychain-db",
]);

const CREDENTIAL_FOLDERS = [
  [".ssh"],
  [".aws"],
  [".gnupg"],
  [".azure"],
  [".kube"],
  [".docker"],
  [".password-store"],
  [".config", "gcloud"],
  [".config", "gh"],
  ["Library", "Keychains"],
  [".local", "share", "keyrings"],
  [".local", "share", "kwalletd"],
  [".pki", "nssdb"],
] as const;

const CREDENTIAL_FILES = [
  [".codex", "auth.json"],
  [".grok", "auth.json"],
  [".config", "antigravity", "plugin-secrets.json"],
  [".gemini", "antigravity", "mcp_oauth_tokens.json"],
  [".gemini", "antigravity-cli", "mcp_oauth_tokens.json"],
  [".local", "share", "opencode", "auth.json"],
  [".copilot", "config.json"],
  ["copilot-owned-home", "config.json"],
] as const;

const SSH_KEY = /^id_(?:rsa|dsa|ecdsa|ed25519|ecdsa_sk|ed25519_sk|xmss)(?:\.pub)?$/;
const ANTIGRAVITY_LOGIN_COPY =
  /^\.antigravity-oauth-token(?:-unified(?:-session)?)?\.(?:.+\.tmp|rollback-.+)$/;
const OLD_ANTIGRAVITY_ROLLBACK = /^\.rollback-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

const contains = (segments: readonly string[], folder: readonly string[]) =>
  segments.some((_, start) =>
    folder.every((part, offset) => segments[start + offset]?.toLowerCase() === part.toLowerCase()),
  );

/**
 * Whether `path` looks like it holds a secret: `.env*`, keys and certificates (`*.pem`, `*.key`,
 * `id_*` SSH keys), registry and login files (`.npmrc`, `.netrc`, …), the coding agents' logins
 * (Antigravity's OAuth files including staged and recovery copies, Claude's `.credentials.json`,
 * Codex's and OpenCode's `auth.json`, the `config.json` GitHub
 * Copilot keeps its sign-in in when the keychain is off, in `~/.copilot` and in Gram's own
 * `copilot-owned-home`), keychains, and anything in
 * a credential folder such as `~/.aws` or `~/.ssh`. Judged on the path alone, with either
 * separator; a file it misses is no more exposed than any other file the user can read.
 */
export function isCredentialPath(path: string): boolean {
  const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
  const name = segments.at(-1);
  if (name === undefined) return false;
  const lower = name.toLowerCase();
  if (lower.startsWith(".env") || CREDENTIAL_NAMES.has(lower) || SSH_KEY.test(lower)) return true;
  if (ANTIGRAVITY_LOGIN_COPY.test(lower)) return true;
  if (
    OLD_ANTIGRAVITY_ROLLBACK.test(lower) &&
    contains(segments.slice(-3, -1), [".gemini", "antigravity-cli"])
  )
    return true;
  const dot = lower.lastIndexOf(".");
  if (dot > 0 && CREDENTIAL_EXTENSIONS.has(lower.slice(dot + 1))) return true;
  const folders = segments.slice(0, -1);
  if (CREDENTIAL_FOLDERS.some((folder) => contains(folders, folder))) return true;
  return CREDENTIAL_FILES.some(
    (file) => lower === file.at(-1) && contains(folders.slice(1 - file.length), file.slice(0, -1)),
  );
}

const AGENT_LOGIN_FOLDERS = [[".claude"], [".codex"], [".copilot"]] as const;

/**
 * The folders no session runs in, as they sit in a home: the credential folders and the agents'
 * login folders. A host resolves each under its own home and compares what it is asked for with
 * where these really are.
 */
export const CREDENTIAL_FOLDERS_IN_HOME: ReadonlyArray<ReadonlyArray<string>> = [
  ...CREDENTIAL_FOLDERS,
  ...AGENT_LOGIN_FOLDERS,
];

/**
 * Whether `path` is a credential folder (`~/.ssh`, `~/.aws`, …), an agent's login folder
 * (`~/.claude`, `~/.codex`, `~/.copilot`) or inside one, judged on the path's names alone. A session never runs
 * there, and a folder picker never offers one. The name is only the first test: a host also
 * compares where the folder really is with where those folders really are.
 */
export function isCredentialFolder(path: string): boolean {
  const segments = path.split(/[\\/]+/).filter((segment) => segment !== "");
  return CREDENTIAL_FOLDERS_IN_HOME.some((folder) => contains(segments, folder));
}
