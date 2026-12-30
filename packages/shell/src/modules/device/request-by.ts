import * as Predicate from "effect/Predicate";
import type { SignedTurnGrant } from "@gram/contracts";

/** What every request says about itself, as the contract decodes it. */
export interface RequestBy {
  readonly requestId: string;
  readonly grant?: SignedTurnGrant;
  readonly standing?: boolean;
  readonly thread: { readonly id: string; readonly title: string };
  readonly actor: { readonly id: string; readonly name: string };
  readonly othersWrote?: boolean;
  readonly anotherPerson?: boolean;
  readonly inChat?: boolean;
  readonly waitedMs?: number;
}

/** What an ask shows of who asks and why: the server's word, but for when the person wrote. */
export const askFields = (
  payload: RequestBy & { readonly reason?: string },
  wroteAt = payload.grant?.grant.issuedAt ?? 0,
) => ({
  thread: { id: payload.thread.id, title: payload.thread.title },
  actorName: payload.actor.name,
  ...(payload.reason === undefined ? {} : { reason: payload.reason }),
  othersWrote: payload.othersWrote === true,
  anotherPerson: payload.anotherPerson === true,
  inChat: payload.inChat === true,
  grantIssuedAt: wroteAt,
});

/** A request as text, the same for the same request however its fields are ordered. */
export const fingerprint = (kind: string, payload: unknown): string =>
  JSON.stringify([kind, payload], (_key, value: unknown) =>
    Predicate.isObject(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : value,
  );
