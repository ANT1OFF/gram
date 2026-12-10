import {
  AgentUnavailable,
  NotFound,
  ReasoningVariant,
  type AgentCapabilities,
  type AgentModel,
  type MessageId,
  type SubscriptionLimitReport,
} from "@gram/contracts";
import type { CopilotClient, Model, SessionEvent } from "@microsoft/copilot-sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type { AgentHost } from "../host.ts";
import { readCopilotSignIn } from "./account.ts";
import { summaryOf, transcriptOf } from "./history.ts";
import { startCopilotRuntime, type CopilotRuntimeTiming } from "./owned-runtime.ts";
import type { CopilotHome, CopilotLaunch } from "./runtime.ts";
import { openCopilotSession, COPILOT_SIGN_IN_MESSAGE } from "./session.ts";
import { previewOf } from "../session-preview.ts";

const isVariant = Schema.is(ReasoningVariant);

/**
 * What Gram offers on Copilot. Approvals are once or for the session: the runtime keeps "always"
 * (a location's or a domain's grant) in its own home, past Gram's cards and outward gate, so Gram
 * never grants it. Its questions (`ask_user`) and plans (leaving plan mode) reach Gram's cards. Past
 * sessions and sub-agents aren't mapped yet; cost is a
 * premium-request multiplier, not money, so it isn't reported as cost.
 */
export const COPILOT_CAPABILITIES: AgentCapabilities = {
  fork: true,
  rewind: "none",
  steer: true,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once", "session"],
  userQuestions: true,
  costReporting: false,
  perTurnModel: true,
  reasoningEffort: true,
  listSessions: true,
  subagentStreams: false,
  stopTasks: false,
};

/** The runtime's models as Gram's picker lists them, with the efforts Gram can name. */
export const copilotModels = (models: ReadonlyArray<Model>): ReadonlyArray<AgentModel> =>
  models
    .filter((model) => model.policy?.state !== "disabled")
    .map((model) => {
      const efforts = (model.supportedReasoningEfforts ?? []).filter(isVariant);
      return {
        id: model.id,
        displayName: model.name,
        supportsEffort: efforts.length > 0,
        ...(efforts.length > 0 ? { efforts } : {}),
        ...(model.capabilities.supports?.vision === true
          ? { inputModalities: ["text", "image"] as const }
          : {}),
      };
    });

const WARN_AT_REMAINING_PERCENT = 10;

const MAX_HISTORY_PAGES = 50;

type QuotaSnapshots = Awaited<ReturnType<CopilotClient["rpc"]["account"]["getQuota"]>>;

/**
 * What each of Copilot's monthly quotas stops: `chat` the account's turns; `premium_interactions`
 * only the premium models (`auto` and the included ones still run). `completions` is the editor's
 * and stops nothing Gram runs, so it is left out.
 */
export const COPILOT_QUOTA_SCOPES: Readonly<Record<string, SubscriptionLimitReport["scope"]>> = {
  chat: "account",
  premium_interactions: "models",
};

/**
 * `account.getQuota`'s snapshots as monthly readings, each with its quota and scope; an unlimited
 * quota says nothing worth showing and is left out. A quota with no reset of its own takes the
 * account's (the runtime gives it on one of them), since all of them turn over with the month.
 * Turns that go on past the quota (overage the plan allows) are `credits`.
 */
export const copilotLimits = (
  snapshots: QuotaSnapshots["quotaSnapshots"],
): ReadonlyArray<SubscriptionLimitReport> => {
  const resets = Object.values(snapshots).flatMap((snapshot) =>
    snapshot?.resetDate === undefined ? [] : [Date.parse(snapshot.resetDate)],
  );
  const monthReset = resets.find(Number.isFinite);
  return Object.entries(snapshots).flatMap(([quota, snapshot]) => {
    const scope = COPILOT_QUOTA_SCOPES[quota];
    if (scope === undefined || snapshot === undefined || snapshot.isUnlimitedEntitlement) return [];
    const remaining = Math.min(100, Math.max(0, snapshot.remainingPercentage));
    const own = snapshot.resetDate === undefined ? Number.NaN : Date.parse(snapshot.resetDate);
    const resetsAt = Number.isFinite(own) ? own : monthReset;
    const goesOn =
      snapshot.usageAllowedWithExhaustedQuota || snapshot.overageAllowedWithExhaustedQuota;
    return [
      {
        window: "monthly",
        quota,
        ...(scope === "models" ? { scope } : {}),
        status:
          remaining <= 0
            ? "rejected"
            : remaining <= WARN_AT_REMAINING_PERCENT
              ? "warning"
              : "allowed",
        utilization: 1 - remaining / 100,
        ...(resetsAt === undefined ? {} : { resetsAt }),
        ...(goesOn ? { credits: true as const } : {}),
      },
    ];
  });
};

export interface CopilotHostConfig {
  /**
   * The pinned runtime to start: Gram's managed install, or the SDK's own package in development.
   * Never fetches: a runtime Gram hasn't installed yet refuses with why. Run in the scope of the
   * session or query that starts it, so whatever it holds the runtime by (the store marked in use)
   * lasts exactly as long as that runtime.
   */
  readonly runtimePath: Effect.Effect<string, AgentUnavailable, Scope.Scope>;
  readonly home: CopilotHome;
  /** The person's environment, before Gram holds back what it withholds from Copilot. */
  readonly inheritedEnv: Effect.Effect<Readonly<Record<string, string | undefined>>>;
  /** Where the host's own queries (models, quota, sign-in) run. */
  readonly workDir: string;
  readonly newMessageId: () => MessageId;
  readonly timing?: CopilotRuntimeTiming;
  /** The machine's OS; Copilot is refused on Windows (`COPILOT_NOT_ON_WINDOWS`). */
  readonly platform?: NodeJS.Platform;
}

/** Why a Copilot thread, model list or quota is refused on Windows. */
export const COPILOT_NOT_ON_WINDOWS =
  "GitHub Copilot doesn't run on Windows in Gram yet: Gram can't yet keep your GitHub CLI sign-in from Copilot there. Pick another agent for this thread.";

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * `AgentHost` for GitHub Copilot: each session, and each query of models, quota or sign-in, on a
 * runtime of its own in Gram's Copilot home. Sessions, models, the account and the quota all
 * need the sign-in Gram noted (`readCopilotSignIn`), so nothing starts a runtime for someone who
 * never signed in, and a runtime must be signed in in Gram as the login noted: a credential left in
 * the home without Gram's note is never used.
 */
export const makeCopilotHost = (config: CopilotHostConfig): AgentHost => {
  const launch = (cwd: string) =>
    Effect.gen(function* () {
      const runtimePath = yield* config.runtimePath;
      const inheritedEnv = yield* config.inheritedEnv;
      return { runtimePath, home: config.home, inheritedEnv, cwd } satisfies CopilotLaunch;
    });

  const query = <T>(what: string, run: (client: CopilotClient) => Promise<T>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* startCopilotRuntime(
          yield* launch(config.workDir),
          config.timing,
        ).pipe(
          Effect.mapError(
            (error) =>
              new AgentUnavailable({
                agent: "copilot",
                reason: "startup-failed",
                message: error.message,
              }),
          ),
        );
        return yield* Effect.tryPromise({
          try: () => run(runtime.client),
          catch: (error) =>
            error instanceof AgentUnavailable
              ? error
              : new AgentUnavailable({
                  agent: "copilot",
                  reason: "startup-failed",
                  message: `${what}: ${describe(error)}`,
                }),
        });
      }),
    );

  const onWindows = (config.platform ?? process.platform) === "win32";
  const notHere = new AgentUnavailable({
    agent: "copilot",
    reason: "startup-failed",
    message: COPILOT_NOT_ON_WINDOWS,
  });
  const notSignedIn = onWindows
    ? notHere
    : new AgentUnavailable({
        agent: "copilot",
        reason: "not-logged-in",
        message: COPILOT_SIGN_IN_MESSAGE,
      });

  const asSignedIn = (client: CopilotClient) =>
    client.getAuthStatus().then((auth) => {
      if (auth.isAuthenticated && auth.authType === "user") return auth;
      throw auth.isAuthenticated
        ? new AgentUnavailable({
            agent: "copilot",
            reason: "third-party-provider",
            message: COPILOT_SIGN_IN_MESSAGE,
          })
        : notSignedIn;
    });

  const signedInQuery = <T>(what: string, run: (client: CopilotClient) => Promise<T>) =>
    Effect.suspend(() => {
      if (onWindows) return Effect.fail(notHere);
      const noted = readCopilotSignIn(config.home);
      if (noted === undefined) return Effect.fail(notSignedIn);
      return query(what, async (client) => {
        const auth = await asSignedIn(client);
        if (auth.login !== noted.login) throw notSignedIn;
        return run(client);
      });
    });

  const readPast = (cwd: string, agentSessionId: string) =>
    signedInQuery("Copilot didn't read the session", async (client) => {
      const session = await client.getSessionMetadata(agentSessionId);
      if (session === undefined || summaryOf(session, cwd) === undefined) return undefined;
      const events: Array<SessionEvent> = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
        const read = await client.rpc.sessions.readPersistedEvents({
          sessionId: agentSessionId,
          max: 1000,
          ...(cursor === undefined ? {} : { cursor }),
        });
        events.push(...read.events);
        if (!read.hasMore || read.cursorStatus !== "ok") break;
        cursor = read.cursor;
      }
      return transcriptOf(events);
    }).pipe(
      Effect.flatMap((messages) =>
        messages === undefined
          ? Effect.fail(
              new NotFound({
                entity: "session",
                id: agentSessionId,
                message: "Copilot has no such session in this folder.",
              }),
            )
          : Effect.succeed(messages),
      ),
    );

  return {
    kind: "copilot",
    capabilities: COPILOT_CAPABILITIES,
    open: (options) =>
      Effect.gen(function* () {
        if (onWindows) return yield* notHere;
        const noted = readCopilotSignIn(config.home);
        if (noted === undefined) return yield* notSignedIn;
        const { cwd: _cwd, ...rest } = yield* launch(options.cwd);
        return yield* openCopilotSession(
          {
            launch: rest,
            newMessageId: config.newMessageId,
            login: noted.login,
            ...(config.timing === undefined ? {} : { timing: config.timing }),
          },
          options,
        );
      }),
    listModels: (options) =>
      options?.profileId !== undefined
        ? Effect.fail(
            new AgentUnavailable({
              agent: "copilot",
              reason: "third-party-provider",
              message: "Copilot runs on its own sign-in, not a gateway.",
            }),
          )
        : signedInQuery("Copilot didn't list its models", (client) => client.listModels()).pipe(
            Effect.map(copilotModels),
          ),
    listSessions: ({ cwd, limit }) =>
      signedInQuery("Copilot didn't list its sessions", (client) =>
        client.listSessions({ workingDirectory: cwd }),
      ).pipe(
        Effect.map((sessions) =>
          sessions
            .flatMap((session) => summaryOf(session, cwd) ?? [])
            .toSorted((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, limit ?? 50),
        ),
      ),
    readSession: ({ cwd, agentSessionId, limit }) =>
      readPast(cwd, agentSessionId).pipe(
        Effect.map((messages) => ({
          agentSessionId,
          cwd,
          messages: limit === undefined ? messages : messages.slice(0, limit),
        })),
      ),
    previewSession: ({ cwd, agentSessionId }) =>
      readPast(cwd, agentSessionId).pipe(
        Effect.map((messages) =>
          previewOf(
            messages.flatMap((message) =>
              message.role === "system" ? [] : [{ role: message.role, text: message.text }],
            ),
          ),
        ),
        Effect.catchTag("NotFound", () => Effect.succeed({})),
      ),
    readAccountScope: Effect.suspend(() => {
      const noted = readCopilotSignIn(config.home);
      return noted === undefined ? Effect.fail(notSignedIn) : Effect.succeed(noted.login);
    }),
    readSubscriptionLimits: signedInQuery("Copilot didn't say its quota", (client) =>
      client.rpc.account.getQuota({}),
    ).pipe(Effect.map((result) => copilotLimits(result.quotaSnapshots))),
  };
};
