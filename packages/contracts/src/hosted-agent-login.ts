import * as Schema from "effect/Schema";

const Address = Schema.String.check(Schema.isMaxLength(2048));

/**
 * The discovery's `agent_login_endpoints`: for each agent the server takes a login of, `import`,
 * which takes `POST {attemptId, auth}`, and `attempt`, an address ending in `/{attemptId}`, which
 * answers how that attempt stands (`HostedAgentLoginStanding`).
 */
export const HostedAgentLoginEndpoints = Schema.Struct({
  antigravity: Schema.optionalKey(Schema.Struct({ import: Address, attempt: Address })),
});
export type HostedAgentLoginEndpoints = typeof HostedAgentLoginEndpoints.Type;

/** The place in an attempt address that the attempt's id fills. */
export const AGENT_LOGIN_ATTEMPT_SLOT = "{attemptId}";

/** The address that answers how attempt `attemptId` stands, from the discovery's `attempt`. */
export const agentLoginAttemptAddress = (template: string, attemptId: string): string =>
  `${template.slice(0, -AGENT_LOGIN_ATTEMPT_SLOT.length)}${attemptId}`;

/**
 * The endpoints Gram keeps of those the discovery named, as a part of the discovery: none from a
 * server that isn't on `https:`, since a login must never go in the clear, even to loopback;
 * otherwise an agent's only when `calledOn` takes its import address and its attempt address, with
 * the slot once, last, as its own path segment.
 */
export const agentLoginsKept = (
  origin: string,
  named: HostedAgentLoginEndpoints | undefined,
  calledOn: (address: string) => boolean,
): { readonly agent_login_endpoints?: HostedAgentLoginEndpoints } => {
  const antigravity = named?.antigravity;
  if (!origin.startsWith("https://")) return {};
  if (antigravity === undefined || !calledOn(antigravity.import)) return {};
  const template = antigravity.attempt;
  const slotted =
    template.endsWith(`/${AGENT_LOGIN_ATTEMPT_SLOT}`) &&
    template.indexOf("{") === template.length - AGENT_LOGIN_ATTEMPT_SLOT.length &&
    template.indexOf("}") === template.length - 1 &&
    calledOn(agentLoginAttemptAddress(template, "a".repeat(16)));
  return slotted ? { agent_login_endpoints: { antigravity } } : {};
};

/** How an attempt stands, as the server answers its `attempt` address, or the import itself. */
export const HostedAgentLoginStanding = Schema.Union([
  Schema.Struct({ state: Schema.Literal("checking") }),
  Schema.Struct({ state: Schema.Literal("cancelled") }),
  Schema.Struct({
    state: Schema.Literal("done"),
    outcome: Schema.String.check(Schema.isMaxLength(64)),
  }),
]);
export type HostedAgentLoginStanding = typeof HostedAgentLoginStanding.Type;
