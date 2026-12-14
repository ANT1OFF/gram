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
 * The addresses an agent's login would be sent to or followed at, the attempt's with its slot
 * filled, which the discovery must place on the server's own origin like its other calls.
 */
export const agentLoginAddresses = (
  named: HostedAgentLoginEndpoints | undefined,
): ReadonlyArray<string> =>
  named?.antigravity === undefined
    ? []
    : [
        named.antigravity.import,
        named.antigravity.attempt.replaceAll(AGENT_LOGIN_ATTEMPT_SLOT, "a".repeat(16)),
      ];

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

/**
 * Who the app's sign-in to a server is for, as its `account_endpoint` answers: the person's id,
 * which must be the sign-in's own subject, the name the server knows them by, and their address
 * there if it has one. Shown in the app's own dialog as where a login goes, never taken from a page.
 */
export const HostedAccount = Schema.Struct({
  sub: Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,128}$/)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  email: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(254))),
});
export type HostedAccount = typeof HostedAccount.Type;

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
