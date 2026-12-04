import { MCP_SERVER_NAME_PATTERN, type McpServerConfig } from "./connectors-config.ts";
import type { McpServerProposal, McpServerProposeInput } from "./mcp-propose.ts";
import { redactText, SECRET_KEY } from "./redact.ts";

/**
 * The checks an MCP server's address or command passes before Gram writes it anywhere: what an
 * agent proposes (`checkMcpServerProposal`) and what the person shares with every agent
 * (`checkSharedServers`). No credential, no hidden characters, and nothing that means one thing
 * here and another there.
 */

/** How much one proposal may carry, so the card stays readable whole. */
export const MCP_PROPOSAL_LIMITS = {
  args: 40,
  env: 20,
  headers: 10,
  /** Characters in any one name, value, argument or command. */
  value: 1000,
  url: 2000,
} as const;

const HIDDEN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];
export const HIDDEN = new RegExp(
  `[${HIDDEN_RANGES.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`,
  "u",
);

const SECRET_PARTS: ReadonlySet<string> = new Set([
  "KEY",
  "APIKEY",
  "ACCESSKEY",
  "PAT",
  "PASS",
  "PASSWD",
  "PWD",
  "AUTH",
  "BEARER",
  "SIG",
  "SIGNATURE",
  "JWT",
  "OTP",
]);

/** An env var, header or query parameter whose name says it holds a credential. */
export const secretName = (name: string): boolean =>
  SECRET_KEY.test(name) ||
  name
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .some((part) => SECRET_PARTS.has(part));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const entropy = (text: string) => {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
};

const AUTH_SCHEME =
  /(?:^|[:=,])\s*(?:basic|bearer|digest|negotiate|ntlm|token|hoba|mutual|vapid|aws4-hmac-sha256|scram-sha-\d+)\s+\S/i;

/**
 * A value shaped like a credential: an auth scheme with its credentials, a provider key the log
 * scrubber knows, a JWT,
 * a private key, or a long run of random-looking letters and digits. A UUID is an identifier, not
 * a key.
 */
export const secretValue = (value: string): boolean => {
  if (AUTH_SCHEME.test(value)) return true;
  if (redactText(value) !== value) return true;
  if (/\beyJ[\w-]{8,}\.[\w-]{8,}\./.test(value)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return true;
  for (const run of value.match(/[A-Za-z0-9+=_-]{32,}/g) ?? []) {
    if (UUID.test(run)) continue;
    if (/^[0-9a-f]+$/i.test(run)) return true;
    if (/[A-Za-z]/.test(run) && /[0-9]/.test(run) && entropy(run) >= 3.8) return true;
  }
  return false;
};

const secretFlag = (flag: string): boolean =>
  /^--?[\w-]+$/.test(flag) && /token|secret|password|passphrase|api[-_]?key|credential/i.test(flag);

/**
 * Env names that choose which program runs, what it loads, where its packages come from, or what
 * it trusts: a value for one can make a confirmed command run something else. Proposals and the
 * shared list both refuse them, by exact name or a prefix only such names use; any case.
 */
export const ENV_CHOOSING_CODE = new RegExp(
  "^(?:" +
    [
      "PATH",
      "PATHEXT",
      "COMSPEC",
      "SHELL",
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "HOMEDRIVE",
      "HOMEPATH",
      "SYSTEMROOT",
      "WINDIR",
      "XDG_\\w+",
      "TMPDIR",
      "TEMP",
      "TMP",
      "LD_\\w+",
      "DYLD_\\w+",
      "GCONV_PATH",
      "GLIBC_TUNABLES",
      "HOSTALIASES",
      "LOCALDOMAIN",
      "RES_OPTIONS",
      "NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED|REPL_EXTERNAL_MODULE|ICU_DATA|USE_ENV_PROXY|COMPILE_CACHE|REDIRECT_WARNINGS)",
      "NPM_CONFIG_\\w+",
      "NPM_TOKEN",
      "YARN_\\w+",
      "PNPM_\\w+",
      "BUN_\\w+",
      "BUN_INSTALL",
      "DENO_\\w+",
      "COREPACK_\\w+",
      "PYTHON(?:PATH|HOME|STARTUP|USERBASE|EXECUTABLE|SAFEPATH|PLATLIBDIR|WARNINGS|INSPECT|BREAKPOINT|PYCACHEPREFIX|NOUSERSITE)",
      "PIP_\\w+",
      "PIPX_\\w+",
      "UV_\\w+",
      "VIRTUAL_ENV",
      "CONDA_\\w+",
      "PERL5\\w+",
      "PERL_\\w+",
      "PERLLIB",
      "RUBY(?:OPT|LIB|_\\w+)",
      "GEM_\\w+",
      "BUNDLE_\\w+",
      "PHPRC",
      "PHP_INI_SCAN_DIR",
      "CLASSPATH",
      "JAVA_HOME",
      "JRE_HOME",
      "JAVA_TOOL_OPTIONS",
      "_JAVA_OPTIONS",
      "JDK_JAVA_OPTIONS",
      "\\w*_OPTS",
      "(?:GRADLE|GRADLE_USER|MAVEN|M2|ANT|SCALA|SBT|GROOVY|KOTLIN|R)_HOME",
      "GO(?:ROOT|PATH|BIN|FLAGS|PROXY|NOPROXY|PRIVATE|INSECURE|SUMDB|NOSUMDB|ENV|TOOLCHAIN|EXPERIMENT|CACHE|MODCACHE|WORK|DEBUG|OS|ARCH|AMD64|ARM|386)",
      "CGO_\\w+",
      "CARGO_\\w+",
      "RUSTUP_\\w+",
      "RUSTC\\w*",
      "RUST\\w*FLAGS",
      "DOTNET_\\w+",
      "CORECLR_\\w+",
      "COMPLUS_\\w+",
      "OPENSSL_\\w+",
      "SSLKEYLOGFILE",
      "(?:PYENV|ASDF|MISE|NVM|VOLTA|RBENV|NODENV|FNM|SDKMAN|JENV)_\\w+",
      "ELECTRON_\\w+",
      "LUA_INIT\\w*",
      "ERL_\\w*FLAGS",
      "ELIXIR_ERL_OPTIONS",
      "R_PROFILE\\w*",
      "R_LIBS\\w*",
      "JULIA_\\w*PATH",
      "GUILE_LOAD\\w*",
      "TCLLIBPATH",
      "BROWSER",
      "PUPPETEER_EXECUTABLE_PATH",
      "CHROME_PATH",
      "PLAYWRIGHT_BROWSERS_PATH",
      "DOCKER_HOST",
      "DOCKER_CONTEXT",
      "DOCKER_CONFIG",
      "KUBECONFIG",
      "SSH_ASKPASS",
      "SUDO_ASKPASS",
      "PAGER",
      "EDITOR",
      "VISUAL",
      "NETRC",
      "WGETRC",
      "CURL_HOME",
      "BASH_ENV",
      "ENV",
      "BASH_FUNC_\\S+",
      "SHELLOPTS",
      "BASHOPTS",
      "ZDOTDIR",
      "PSMODULEPATH",
      "PS4",
      "IFS",
      "LESSOPEN",
      "GIT_\\w+",
      "SSL_CERT_\\w+",
      "\\w*_CA_BUNDLE",
      "\\w*CA_CERTS",
      "HTTPS?_PROXY",
      "ALL_PROXY",
      "NO_PROXY",
      "GLOBAL_AGENT_\\w+",
      "__PROTO__",
    ].join("|") +
    ")$",
  "i",
);

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

const REFUSE_SECRET =
  "Add credentials yourself in Settings → Connectors or the CLI, where Gram never sees them.";

const urlCredential = (url: URL, where: string): string | undefined => {
  if (url.username !== "" || url.password !== "") {
    return `${where} carries a user name or password. ${REFUSE_SECRET}`;
  }
  for (const [key, value] of url.searchParams) {
    if (secretName(key) || secretValue(value)) {
      return `${where} carries a credential in its query (${key}). ${REFUSE_SECRET}`;
    }
  }
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch (_aMalformedEscapeIsCheckedAsWritten) {}
  return secretValue(path) ? `${where} has a key-shaped path. ${REFUSE_SECRET}` : undefined;
};

const parseUrl = (url: string): URL | undefined => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};

export const checkUrl = (
  url: string,
  where: string,
):
  | { readonly ok: true; readonly href: string; readonly host: string }
  | { readonly ok: false; readonly error: string } => {
  if (url.length > MCP_PROPOSAL_LIMITS.url || HIDDEN.test(url)) {
    return { ok: false, error: `${where} is too long or has hidden characters.` };
  }
  const parsed = parseUrl(url);
  if (parsed === undefined) return { ok: false, error: `${where} isn't a URL.` };
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: `${where} must be https.` };
  }
  if (parsed.protocol === "http:" && !LOOPBACK.has(parsed.hostname)) {
    return {
      ok: false,
      error: `${where} must be https; plain http is only for this machine (localhost).`,
    };
  }
  const credential = urlCredential(parsed, where);
  if (credential !== undefined) return { ok: false, error: credential };
  if (parsed.hash !== "") return { ok: false, error: `${where} has a #fragment; leave it out.` };
  return { ok: true, href: parsed.href, host: parsed.host };
};

export const checkPairs = (
  values: Readonly<Record<string, string>> | undefined,
  kind: "env" | "header",
  errors: Array<string>,
): ReadonlyArray<{ readonly name: string; readonly value: string }> => {
  const pairs = Object.entries(values ?? {}).map(([name, value]) => ({ name, value }));
  const max = kind === "env" ? MCP_PROPOSAL_LIMITS.env : MCP_PROPOSAL_LIMITS.headers;
  if (pairs.length > max) errors.push(`At most ${max} ${kind === "env" ? "env vars" : "headers"}.`);
  for (const { name, value } of pairs) {
    const label = kind === "env" ? `Env var ${name}` : `Header ${name}`;
    if (!(kind === "env" ? ENV_NAME : HEADER_NAME).test(name)) {
      errors.push(`${label} isn't a valid ${kind === "env" ? "variable" : "header"} name.`);
    } else if (HIDDEN.test(value) || value.length > MCP_PROPOSAL_LIMITS.value) {
      errors.push(`${label}'s value has hidden characters or is too long.`);
    } else if (secretName(name) || secretValue(value)) {
      errors.push(`${label} looks like a credential. ${REFUSE_SECRET}`);
    } else if (kind === "env" && ENV_CHOOSING_CODE.test(name)) {
      errors.push(
        `Env var ${name} changes which program runs or what it loads, so it can't be proposed.`,
      );
    }
  }
  return pairs;
};

export const checkArgs = (args: ReadonlyArray<string>, errors: Array<string>) => {
  if (args.length > MCP_PROPOSAL_LIMITS.args)
    errors.push(`At most ${MCP_PROPOSAL_LIMITS.args} arguments.`);
  args.forEach((arg, i) => {
    const label = `Argument ${i + 1}`;
    const [flag, attached] =
      arg.startsWith("-") && arg.includes("=")
        ? [arg.slice(0, arg.indexOf("=")), true]
        : [arg, false];
    if (HIDDEN.test(arg) || arg.length > MCP_PROPOSAL_LIMITS.value) {
      errors.push(`${label} has hidden characters or is too long.`);
    } else if (secretFlag(flag) && (attached || i + 1 < args.length)) {
      errors.push(`${label} (${flag}) passes a credential. ${REFUSE_SECRET}`);
    } else if (secretValue(arg)) {
      errors.push(`${label} looks like a credential. ${REFUSE_SECRET}`);
    } else {
      const url = /^https?:\/\//i.test(arg) ? parseUrl(arg) : undefined;
      const credential = url === undefined ? undefined : urlCredential(url, label);
      if (credential !== undefined) errors.push(credential);
    }
  });
};

/** The system a command will run on: Windows reads a path rooted on no drive as the current one's. */
export type CommandPlatform = "windows" | "posix";

const notAbsoluteNorBare = (command: string, platform: CommandPlatform): boolean => {
  if (/^[A-Za-z]:[\\/]/.test(command) || /^\\\\[^\\]/.test(command)) return false;
  if (command.startsWith("/") && platform === "posix") return false;
  return /[\\/]/.test(command) || /^[A-Za-z]:/.test(command);
};

export const checkCommand = (
  command: string,
  errors: Array<string>,
  platform: CommandPlatform = "posix",
) => {
  if (command.trim() !== command || command === "")
    errors.push("The command has spaces around it.");
  if (HIDDEN.test(command) || command.length > MCP_PROPOSAL_LIMITS.value) {
    errors.push("The command has hidden characters or is too long.");
  } else if (secretValue(command)) {
    errors.push(`The command looks like a credential. ${REFUSE_SECRET}`);
  } else if (notAbsoluteNorBare(command, platform)) {
    errors.push("The command is a relative path: use an absolute path or a program on PATH.");
  }
};

/**
 * Where a server is reached or what runs it, checked as a proposal's is: an https URL (plain
 * http on this machine only) with no credential in it, or a command and arguments that carry
 * none. `url` comes back as `URL` reads it.
 */
/** What an agent fills in when it starts a server: Claude Code's `${…}`, OpenCode's `{env:…}`, `{file:…}`. */
export const FILLED_IN_BY_AGENT = /\$\{|\{\s*(?:env|file)\s*:/i;

/** Why a server naming something an agent fills in is refused. */
export const EXPANSION_REFUSED =
  "It names something an agent fills in when it starts the server (${…}, {env:…} or {file:…}), so what runs wouldn't be what you see. Write the value itself.";

export const checkMcpTransport = (
  server:
    | { readonly type: "http"; readonly url: string }
    | { readonly type: "stdio"; readonly command: string; readonly args?: ReadonlyArray<string> },
  platform: CommandPlatform = "posix",
):
  | { readonly ok: true; readonly url?: string }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> } => {
  const errors: Array<string> = [];
  const words = server.type === "stdio" ? [server.command, ...(server.args ?? [])] : [server.url];
  if (words.some((word) => FILLED_IN_BY_AGENT.test(word))) errors.push(EXPANSION_REFUSED);
  if (server.type === "stdio") {
    checkCommand(server.command, errors, platform);
    checkArgs(server.args ?? [], errors);
    return errors.length > 0 ? { ok: false, errors } : { ok: true };
  }
  if (errors.length > 0) return { ok: false, errors };
  const url = checkUrl(server.url, "The URL");
  return url.ok ? { ok: true, url: url.href } : { ok: false, errors: [url.error] };
};

export type McpProposalCheck =
  | { readonly ok: true; readonly proposal: McpServerProposal }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

/**
 * `input` checked whole before any card: a valid, unreserved name, targets that can run it at the
 * scope asked, and no credential anywhere in it. A remote URL is written as `URL` reads it, so the
 * card shows what is written.
 */
export const checkMcpServerProposal = (
  input: McpServerProposeInput,
  reserved: ReadonlyArray<string> = [],
  platform: CommandPlatform = "posix",
): McpProposalCheck => {
  const errors: Array<string> = [];
  const name = input.name;
  if (!MCP_SERVER_NAME_PATTERN.test(name)) {
    errors.push("The name uses letters, digits, dashes or underscores, up to 64.");
  } else if (reserved.some((taken) => taken.toLowerCase() === name.toLowerCase())) {
    errors.push(`${name} is Gram's own server; pick another name.`);
  }
  const reason = input.reason.replace(/\s+/g, " ").trim();
  if (reason === "") errors.push("Say why in reason; the card shows it.");
  if (HIDDEN.test(input.reason)) errors.push("The reason has hidden characters.");
  const targets = [...new Set(input.targets)];
  const scope = input.scope ?? "user";
  const server = input.server;
  let config: McpServerConfig = server;
  if (server.type === "stdio") {
    checkCommand(server.command, errors, platform);
    checkArgs(server.args ?? [], errors);
    checkPairs(server.env, "env", errors);
  } else {
    const url = checkUrl(server.url, "The URL");
    if (!url.ok) errors.push(url.error);
    else config = { ...server, url: url.href };
    checkPairs(server.headers, "header", errors);
    if (server.type === "sse" && targets.includes("codex")) {
      errors.push(
        "Codex connects over streamable HTTP only, not SSE: use http, or target Claude Code alone.",
      );
    }
  }
  if (scope === "project" && targets.includes("codex")) {
    errors.push(
      "Codex keeps MCP servers for every project only: use scope user, or target Claude Code alone.",
    );
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    proposal: { name, config, targets, scope, replace: input.replace === true, reason },
  };
};
