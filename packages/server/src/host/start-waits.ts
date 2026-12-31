import { type HostHello, hostServes } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Rpc } from "../platform/unstable.ts";

const LOOK_EVERY_MS = 500;
const LOOKS_FOR_THE_OPEN = 60;

/** What a session that is opening waits for, until it is open (`start-waits`). */
export const HostStartWaitsRpc = Rpc.make("host.sessions.startWaits", {
  payload: { handle: Schema.String },
  success: Schema.String,
  stream: true,
});

type Opening = { readonly state: string; readonly waitsFor?: string };

/**
 * What the open `look` reads waits for, each once, until it is over. Asked for as the open is, it
 * may come first, so an open not begun is looked for half a minute.
 */
export const startWaitsOf = (look: () => Opening | undefined): Stream.Stream<string> =>
  Stream.suspend(() => {
    let looks = 0;
    let met = false;
    let said: string | undefined;
    return Stream.tick(LOOK_EVERY_MS).pipe(
      Stream.map(() => {
        looks += 1;
        const opening = look();
        met ||= opening !== undefined;
        return opening;
      }),
      Stream.takeWhile((opening) =>
        opening === undefined ? !met && looks < LOOKS_FOR_THE_OPEN : opening.state === "opening",
      ),
      Stream.flatMap((opening) => {
        const message = opening?.waitsFor;
        if (message === undefined || message === said) return Stream.empty;
        said = message;
        return Stream.succeed(message);
      }),
    );
  });

/** Runs `open`, telling `say` meanwhile what the session waits for. */
export const sayingStartWaits = <A, E>(
  open: Effect.Effect<A, E>,
  waits: Stream.Stream<string> | undefined,
  say: ((message: string) => Effect.Effect<void>) | undefined,
): Effect.Effect<A, E> =>
  waits === undefined || say === undefined
    ? open
    : Effect.scoped(Effect.andThen(Effect.forkScoped(Stream.runForEach(waits, say)), open));

/** A host's sessions as they say what a start waits for. */
export interface StartWaits {
  /** What the session waits for while it opens; nothing from a host that doesn't say. */
  readonly startWaits?: (handle: string) => Stream.Stream<string>;
}

/** What a session's start waits for, asked with `ask` of a host whose hello names `start-waits`. */
export const startWaitsOn =
  <E>(
    hello: Pick<HostHello, "capabilities" | "features">,
    ask: (at: { readonly handle: string }) => Stream.Stream<string, E>,
  ) =>
  (handle: string): Stream.Stream<string> =>
    hostServes(hello, "start-waits")
      ? ask({ handle }).pipe(Stream.catch(() => Stream.empty))
      : Stream.empty;
