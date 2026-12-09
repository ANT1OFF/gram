import { ReasoningVariant, type AgentModel, type LimitReport } from "@gram/contracts";
import { CopilotClient, type Model } from "@microsoft/copilot-sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { copilotClientOptions, type CopilotLaunch } from "./runtime.ts";
import { CopilotUnavailable } from "./session.ts";

const isVariant = Schema.is(ReasoningVariant);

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

/**
 * A reading of a Copilot quota. Copilot's window is a month, which Gram's subscription limits
 * (`SUBSCRIPTION_LIMIT_WINDOWS`: five hours, seven days) don't have: `monthly` needs adding there,
 * and to the limit poller and the usage view, before these can be shown.
 */
export interface CopilotLimitReport extends LimitReport {
  readonly window: "monthly";
  /** Which of the runtime's quotas: `premium_interactions`, `chat` or `completions`. */
  readonly quota: string;
  readonly utilization: number;
}

const WARN_AT_REMAINING_PERCENT = 10;

type QuotaSnapshots = Awaited<ReturnType<CopilotClient["rpc"]["account"]["getQuota"]>>;

/**
 * `account.getQuota`'s snapshots as monthly readings; an unlimited quota says nothing worth
 * showing and is left out. Turns that go on past the quota (overage the plan allows) are `credits`.
 */
export const copilotLimits = (
  snapshots: QuotaSnapshots["quotaSnapshots"],
): ReadonlyArray<CopilotLimitReport> =>
  Object.entries(snapshots).flatMap(([quota, snapshot]) => {
    if (snapshot === undefined || snapshot.isUnlimitedEntitlement) return [];
    const remaining = Math.min(100, Math.max(0, snapshot.remainingPercentage));
    const resetsAt = snapshot.resetDate === undefined ? NaN : Date.parse(snapshot.resetDate);
    const goesOn =
      snapshot.usageAllowedWithExhaustedQuota || snapshot.overageAllowedWithExhaustedQuota;
    return [
      {
        window: "monthly",
        quota,
        status:
          remaining <= 0
            ? "rejected"
            : remaining <= WARN_AT_REMAINING_PERCENT
              ? "warning"
              : "allowed",
        utilization: 1 - remaining / 100,
        ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
        ...(goesOn ? { credits: true as const } : {}),
      },
    ];
  });

const onOwnRuntime = <T>(
  launch: CopilotLaunch,
  what: string,
  query: (client: CopilotClient) => Promise<T>,
): Effect.Effect<T, CopilotUnavailable> =>
  Effect.tryPromise({
    try: async () => {
      const client = new CopilotClient(copilotClientOptions(launch));
      try {
        await client.start();
        return await query(client);
      } finally {
        await client.stop().catch(() => []);
      }
    },
    catch: (error) =>
      new CopilotUnavailable({
        message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  });

/** The models the Copilot sign-in in Gram's home may use. */
export const listCopilotModels = (launch: CopilotLaunch) =>
  onOwnRuntime(launch, "Copilot didn't list its models", (client) => client.listModels()).pipe(
    Effect.map(copilotModels),
  );

/** The monthly quota of the Copilot sign-in in Gram's home. Experimental in the SDK. */
export const readCopilotLimits = (launch: CopilotLaunch) =>
  onOwnRuntime(launch, "Copilot didn't say its quota", (client) =>
    client.rpc.account.getQuota({}),
  ).pipe(Effect.map((result) => copilotLimits(result.quotaSnapshots)));

/** Whether Gram's home holds a Copilot sign-in, and as whom; never a token. */
export const copilotSignedIn = (launch: CopilotLaunch) =>
  onOwnRuntime(launch, "Copilot didn't say how it is signed in", (client) =>
    client.getAuthStatus(),
  ).pipe(
    Effect.map((status) => ({
      signedIn: status.isAuthenticated && status.authType === "user",
      ...(status.authType === undefined ? {} : { source: status.authType }),
      ...(status.login === undefined ? {} : { login: status.login }),
    })),
  );
