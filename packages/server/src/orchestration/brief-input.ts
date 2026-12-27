import type { AskedBy, Thread, UserInput } from "@gram/contracts";

/**
 * A worker's brief as its orchestrator's message. One an event routine wrote also quotes what the
 * event says, which is whoever's on GitHub.
 */
export const briefInput = (
  {
    brief,
    routine,
  }: { readonly brief: string; readonly routine?: { readonly event?: string } | undefined },
  caller: Pick<Thread, "id" | "title">,
  askedBy: AskedBy | undefined,
): UserInput => ({
  text: brief,
  origin: {
    threadId: caller.id,
    title: caller.title,
    depth: 1,
    role: "orchestrator",
    ...(askedBy === undefined ? {} : { askedBy }),
  },
  ...(routine?.event === undefined ? {} : { quotesOthers: true, fromOutside: true }),
});
