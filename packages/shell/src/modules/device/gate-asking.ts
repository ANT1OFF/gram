/** How long an id nobody has asked for yet is waited on: a request and the question about it race. */
export const ASKED_UNKNOWN_MS = 10_000;
const WAITING_MOST = 256;

type Told = (asking: boolean) => void;

/** Which requests the person is asked about now, for whoever wants to hear of it as it happens. */
export const makeAsking = (known: (requestId: string) => "running" | "over" | undefined) => {
  const asking = new Set<string>();
  const waiting = new Map<string, Set<Told>>();
  const tell = (requestId: string, is: boolean) => {
    const told = waiting.get(requestId);
    waiting.delete(requestId);
    for (const each of told ?? []) each(is);
  };
  return {
    starts: (requestId: string): void => {
      asking.add(requestId);
      tell(requestId, true);
    },
    over: (requestId: string): void => {
      asking.delete(requestId);
      tell(requestId, false);
    },
    asked: (requestId: string, left?: AbortSignal): Promise<boolean> => {
      if (asking.has(requestId)) return Promise.resolve(true);
      if (known(requestId) === "over" || left?.aborted === true || waiting.size >= WAITING_MOST)
        return Promise.resolve(false);
      return new Promise((done) => {
        const each = waiting.get(requestId) ?? new Set<Told>();
        const settle: Told = (is) => {
          clearTimeout(late);
          left?.removeEventListener("abort", leave);
          each.delete(settle);
          done(is);
        };
        const leave = () => settle(false);
        const late = setTimeout(() => {
          if (known(requestId) === undefined) settle(false);
        }, ASKED_UNKNOWN_MS);
        each.add(settle);
        waiting.set(requestId, each);
        left?.addEventListener("abort", leave, { once: true });
      });
    },
  };
};
