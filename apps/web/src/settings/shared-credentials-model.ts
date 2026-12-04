import { sharedValueNames, type SharedMcpServer, type SharedMcpServerEntry } from "@gram/contracts";

/** Whether Gram signs in to `server` with OAuth. */
export const signsIn = (server: SharedMcpServer): boolean =>
  server.server.type === "http" && server.server.oauth === true;

/** The names of the values `server` takes, as the person wrote them. */
export const valueNamesOf = (server: SharedMcpServer): ReadonlyArray<string> =>
  server.server.type === "http"
    ? [...new Set(server.server.headers ?? [])]
    : [...new Set(server.server.env ?? [])];

/** `server` taking a value named `name` too: a header for a remote server, a variable for a program. */
export const withValueName = (server: SharedMcpServer, name: string): SharedMcpServer => {
  const names = [...valueNamesOf(server), name.trim()];
  return server.server.type === "http"
    ? { ...server, server: { ...server.server, headers: names } }
    : { ...server, server: { ...server.server, env: names } };
};

/** `server` with Gram signing in to it. */
export const withSignIn = (server: SharedMcpServer): SharedMcpServer =>
  server.server.type === "http" ? { ...server, server: { ...server.server, oauth: true } } : server;

/** What a row offers first for its key or sign-in. */
export type CredentialStep =
  | { readonly kind: "value"; readonly name: string; readonly label: string }
  | { readonly kind: "sign-in"; readonly label: string };

/** How a row's key or sign-in stands, in words, and what it offers first. */
export interface CredentialView {
  readonly tone: "ok" | "needs" | "bad";
  readonly text: string;
  /** The host Gram signs in at, said after `text`, which ends where it goes. */
  readonly at?: string;
  readonly step?: CredentialStep;
}

const listed = (names: ReadonlyArray<string>) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * How `entry`'s key or sign-in stands, from what Gram knows of it (`health`), for a confirmed row:
 * `undefined` for a server that takes neither.
 */
export const credentialView = (entry: SharedMcpServerEntry): CredentialView | undefined => {
  const { server } = entry;
  const names = sharedValueNames(server.server);
  if (names.length === 0 && !signsIn(server)) return undefined;
  if (entry.valuesUnread === true)
    return {
      tone: "bad",
      text: "Gram can't read its key store, so it can't tell which keys are set, and no agent gets this server.",
    };
  const missing = (entry.values ?? []).filter((each) => !each.set).map((each) => each.name);
  const written = (name: string) =>
    valueNamesOf(server).find((each) => each.toLowerCase() === name.toLowerCase()) ?? name;
  switch (entry.health) {
    case "needs-sign-in":
      return entry.signsInAt === undefined
        ? {
            tone: "needs",
            text: "Needs you to sign in once. No agent gets it until then.",
            step: { kind: "sign-in", label: "Sign in" },
          }
        : {
            tone: "needs",
            text: "Gram is signed out, or the server no longer takes its sign-in. No agent gets it until you sign in at",
            at: entry.signsInAt,
            step: { kind: "sign-in", label: "Sign in again" },
          };
    case "needs-key":
      return {
        tone: "needs",
        text: `Needs ${listed(missing.map(written))}. No agent gets it until then.`,
        ...(missing[0] === undefined
          ? {}
          : { step: { kind: "value", name: written(missing[0]), label: "Add key" } }),
      };
    case "refused": {
      const first = valueNamesOf(server)[0];
      return {
        tone: "bad",
        text: "The server refused its key on the last call.",
        ...(first === undefined
          ? {}
          : { step: { kind: "value", name: first, label: "Replace key" } }),
      };
    }
    case "failing":
      return { tone: "bad", text: "Gram couldn't reach it on the last call." };
    default:
      break;
  }
  if (signsIn(server))
    return entry.signsInAt === undefined
      ? { tone: "ok", text: "Signed in" }
      : { tone: "ok", text: "Signed in at", at: entry.signsInAt };
  const kept = listed(valueNamesOf(server));
  return {
    tone: "ok",
    text:
      server.server.type === "http"
        ? `Gram adds ${kept} from its key store`
        : `Gets ${kept} from Gram's key store`,
  };
};

const AGENTS_LEFT_OUT: Readonly<
  Record<NonNullable<SharedMcpServerEntry["valuesNotFor"]>[number], string>
> = {
  opencode: "OpenCode",
  "older-claude": "Claude Code before 2.1.330",
  "folder-not-trusted": "folders you haven't said you trust",
};

/** Who doesn't get `entry` though it is on for them, in one line: "Not given to OpenCode or …". */
export const notGivenText = (entry: SharedMcpServerEntry): string | undefined => {
  const left = entry.valuesNotFor ?? [];
  if (left.length === 0) return undefined;
  const agents = left
    .filter((each) => each !== "folder-not-trusted")
    .map((each) => AGENTS_LEFT_OUT[each]);
  const where = left.includes("folder-not-trusted")
    ? `, nor in ${AGENTS_LEFT_OUT["folder-not-trusted"]}`
    : "";
  return `Not given to ${agents.join(" or ")}${where}`;
};

/** Why `entry` isn't given where `notGivenText` says, one reason each. */
export const notGivenReasons = (entry: SharedMcpServerEntry): ReadonlyArray<string> =>
  (entry.valuesNotFor ?? []).map((each) =>
    each === "opencode"
      ? "OpenCode starts every program with its own whole environment, so it would hand this server's key or sign-in to all of them."
      : each === "older-claude"
        ? "Claude Code before 2.1.330 takes its servers on its command line, where other users of this computer could read them. Update Claude Code and it gets this server."
        : "A program such as npx, uvx or python -m prefers a folder's own copy of what it runs, so a repository could run its own program with these values. Trust a folder below and threads there get it.",
  );
