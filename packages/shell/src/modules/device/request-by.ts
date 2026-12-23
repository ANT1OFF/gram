import type { SignedTurnGrant } from "@gram/contracts";

/** What every request says about itself, as the contract decodes it. */
export interface RequestBy {
  readonly requestId: string;
  readonly grant: SignedTurnGrant;
  readonly thread: { readonly id: string; readonly title: string };
  readonly actor: { readonly id: string; readonly name: string };
  readonly othersWrote?: boolean;
}

/** What an ask shows of who asks and why: the server's word, but for when the person wrote. */
export const askFields = (payload: RequestBy & { readonly reason?: string }) => ({
  thread: { id: payload.thread.id, title: payload.thread.title },
  actorName: payload.actor.name,
  ...(payload.reason === undefined ? {} : { reason: payload.reason }),
  othersWrote: payload.othersWrote === true,
  grantIssuedAt: payload.grant.grant.issuedAt,
});
