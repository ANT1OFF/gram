import { createHash } from "node:crypto";

import {
  HOSTED_COMPANION_MESSAGES,
  HOSTED_COMPANION_TEXT_MAX,
  HostedCompanionConversation,
  type HostedCompanionProblem,
  type HostedCompanionTarget,
  HostedCompanionView,
  type HostedDiscovery,
  type HostedWorkspace,
  keepsCompanion,
} from "@gram/contracts";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  authorizedCall,
  type Failed,
  type HostedCalls,
  readBounded,
  refusalOf,
  type TokenKeeper,
  UNREADABLE,
} from "./hosted.ts";
import { sameOrigin } from "./same-origin.ts";

type Refused = { readonly ok: false; readonly problem: HostedCompanionProblem };

/** The companion a server signed in to keeps for the person (`companion_endpoint`). */
export interface HostedCompanions {
  /** Each workspace of a server signed in to that keeps one. */
  readonly companionTargets: () => ReadonlyArray<HostedCompanionTarget>;
  /** The companion there now, and the newest of its conversation, with that sign-in (`companion`). */
  readonly readCompanion: (
    origin: string,
    workspaceId: string,
  ) => Promise<
    | {
        readonly ok: true;
        readonly account: string;
        readonly view: HostedCompanionView;
        readonly conversation: HostedCompanionConversation;
      }
    | Refused
  >;
  /**
   * Sends it a message as the person typed it, when `account` is still the one signed in. A second
   * send of a `key` is the same message.
   */
  readonly tellCompanion: (
    origin: string,
    workspaceId: string,
    message: { readonly account: string; readonly key: string; readonly text: string },
  ) => Promise<{ readonly ok: true } | Refused>;
}

interface CompanionServerSide {
  readonly origin: string;
  readonly discovery: HostedDiscovery;
  readonly keeper: TokenKeeper;
  readonly workspaces: ReadonlyArray<HostedWorkspace>;
}

const SEND_WAIT_MS = 40_000;
const ASK_TURNED_DOWN_SIGN_IN_AGAIN_MS = 60_000;
const ANSWER_MOST_BYTES = 1024 * 1024;

const problem = (kind: HostedCompanionProblem["kind"], text: string): Refused => ({
  ok: false,
  problem: { kind, text: [...text].slice(0, 400).join("") },
});

const signedOutOf = (server: string): Refused =>
  problem("signIn", `You're signed out of ${server}.`);
const uncoveredBy = (server: string): Refused =>
  problem(
    "signIn",
    `Your sign-in to ${server} doesn't cover your companion. Tick it when you sign in again.`,
  );

const refusedCall = (refusal: Failed, server: string): Refused =>
  refusal.signedOut === true
    ? signedOutOf(server)
    : refusal.uncovered === true
      ? uncoveredBy(server)
      : problem("offline", `${server} isn't answering.`);

const refusedStatus = (status: number, answer: unknown, server: string): Refused => {
  if (status === 401) return signedOutOf(server);
  if (status >= 500 || status === 429) return problem("offline", `${server} isn't answering.`);
  return problem("refused", refusalOf(answer) ?? `${server} refused the call.`);
};

const accountOf = ({ origin, keeper }: CompanionServerSide): string =>
  createHash("sha256")
    .update(JSON.stringify(["companion", origin, keeper.subject]))
    .digest("base64url")
    .slice(0, 32);

const answerOf = async (response: Response): Promise<unknown> => {
  const text = await readBounded(response, ANSWER_MOST_BYTES);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const decodeView = Schema.decodeUnknownOption(HostedCompanionView);
const decodeConversation = Schema.decodeUnknownOption(HostedCompanionConversation);

const cut = (text: unknown): unknown =>
  typeof text === "string" && text.length > HOSTED_COMPANION_TEXT_MAX
    ? `${text.slice(0, HOSTED_COMPANION_TEXT_MAX - 1)}…`
    : text;

const withoutOwnOrigin = (message: Readonly<Record<string, unknown>>, here: string) => {
  const { origin, ...rest } = message;
  return Predicate.isObject(origin) && origin["kind"] === "app" && origin["name"] === here
    ? rest
    : message;
};

const conversationOf = (
  answer: unknown,
  here: string,
): Option.Option<HostedCompanionConversation> => {
  if (!Predicate.isObject(answer) || !Array.isArray(answer["messages"])) return Option.none();
  return decodeConversation({
    working: answer["working"] === true,
    more: answer["more"] === true,
    messages: answer["messages"].map((message: unknown) =>
      Predicate.isObject(message)
        ? {
            ...withoutOwnOrigin(message, here),
            text: cut(message["text"]),
            ...("excerpt" in message ? { excerpt: cut(message["excerpt"]) } : {}),
          }
        : message,
    ),
    ...(Array.isArray(answer["takenOver"]) ? { takenOver: answer["takenOver"] } : {}),
  });
};

/** The device's companion calls over the servers it is signed in to. */
export const hostedCompanions = <S extends CompanionServerSide>(deps: {
  readonly servers: () => Iterable<S>;
  readonly callsOf: (server: S) => HostedCalls;
  /** What this machine is called, for the server to show beside a message sent from it. */
  readonly machineFrom: () => string;
}): HostedCompanions => {
  const turnedDown = new WeakMap<TokenKeeper, { readonly refused: Refused; readonly at: number }>();
  const settle = (keeper: TokenKeeper, refused: Refused): Refused => {
    if (refused.problem.kind === "signIn") turnedDown.set(keeper, { refused, at: Date.now() });
    return refused;
  };
  const appName = () => [...`Gram on ${deps.machineFrom()}`].slice(0, 60).join("");
  const reach = (
    origin: string,
    workspaceId: string,
  ): { readonly ok: true; readonly server: S } | Refused => {
    const server = [...deps.servers()].find((each) => each.origin === origin);
    if (server === undefined) return signedOutOf(new URL(origin).host);
    if (server.keeper.signedOut()) return signedOutOf(server.discovery.name);
    if (!keepsCompanion(server.discovery))
      return problem("refused", `${server.discovery.name} keeps no companion for this app.`);
    if (server.workspaces.length === 0)
      return problem("offline", `${server.discovery.name} isn't answering.`);
    if (!server.workspaces.some((each) => each.id === workspaceId))
      return problem("refused", "That workspace isn't one of yours there.");
    return { ok: true, server };
  };
  const call = async (
    server: S,
    endpoint: string,
    body: unknown,
    waitMs?: number,
  ): Promise<{ readonly ok: true; readonly answer: unknown } | Refused> => {
    const known = turnedDown.get(server.keeper);
    if (known !== undefined && Date.now() - known.at < ASK_TURNED_DOWN_SIGN_IN_AGAIN_MS)
      return known.refused;
    const calls = deps.callsOf(server);
    const name = server.discovery.name;
    const response = await authorizedCall(
      calls.keeper,
      calls.key,
      "companion",
      calls.fetch,
      "POST",
      endpoint,
      body,
      waitMs,
    );
    if ("why" in response) return settle(server.keeper, refusedCall(response, name));
    const answer = await answerOf(response);
    return response.status === 200
      ? { ok: true, answer }
      : settle(server.keeper, refusedStatus(response.status, answer, name));
  };
  return {
    companionTargets: () =>
      [...deps.servers()]
        .filter((server) => !server.keeper.signedOut() && keepsCompanion(server.discovery))
        .flatMap((server) =>
          server.workspaces.map((workspace) => ({
            origin: server.origin,
            server: server.discovery.name,
            workspaceId: workspace.id,
            workspace: workspace.name,
            organisation: workspace.organisation,
          })),
        ),
    readCompanion: async (origin, workspaceId) => {
      const reached = reach(origin, workspaceId);
      if (!reached.ok) return reached;
      const { server } = reached;
      const { companion_endpoint: at, companion_conversation_endpoint: said } = server.discovery;
      if (at === undefined || said === undefined) return problem("refused", UNREADABLE);
      const [seen, read] = await Promise.all([
        call(server, at, { workspaceId }),
        call(server, said, { workspaceId, limit: HOSTED_COMPANION_MESSAGES }),
      ]);
      if (!seen.ok) return seen;
      if (!read.ok) return read;
      const view = decodeView(seen.answer);
      const conversation = conversationOf(read.answer, appName());
      if (Option.isNone(view) || Option.isNone(conversation)) return problem("refused", UNREADABLE);
      return {
        ok: true,
        account: accountOf(server),
        view: {
          ...view.value,
          page: sameOrigin(view.value.page, origin) ? view.value.page : origin,
        },
        conversation: conversation.value,
      };
    },
    tellCompanion: async (origin, workspaceId, { account, key, text }) => {
      const reached = reach(origin, workspaceId);
      if (!reached.ok) return reached;
      const { server } = reached;
      const endpoint = server.discovery.companion_message_endpoint;
      if (endpoint === undefined) return problem("refused", UNREADABLE);
      if (account !== accountOf(server))
        return problem("refused", "This was written while someone else was signed in.");
      const said = { workspaceId, key, text, from: appName() };
      const sent = await call(server, endpoint, said, SEND_WAIT_MS);
      return sent.ok ? { ok: true } : sent;
    },
  };
};
