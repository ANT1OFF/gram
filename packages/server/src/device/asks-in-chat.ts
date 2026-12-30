import type { DynamicToolUIPart } from "ai";
import { revealHidden, type ThreadId } from "@gram/contracts";
import { randomUUID } from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { OnlineDevice } from "./devices.ts";

/**
 * How long a device that doesn't say when it asks (`DeviceHello.asks`) goes without an answer before
 * it is taken to be asking. A folder allowed beforehand is answered well within it.
 */
export const TAKEN_TO_ASK_AFTER = Duration.seconds(3);

/** What the thread shows of a request while the device asks, as the server has it. */
export interface ShownInChat {
  /** The tool's name, and what of its input tells this call from the thread's others. */
  readonly tool: string;
  readonly call: Readonly<Record<string, string | undefined>>;
  /** "Run a command", "Read a file", as the device's own card says it. */
  readonly does: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** The agent's own words for why. */
  readonly reason?: string | undefined;
  /** The device asks nothing about this one, such as a step in an app they said yes to. */
  readonly unasked?: boolean;
}

export interface AskedInChat {
  readonly threadId: ThreadId;
  readonly device: OnlineDevice;
  readonly requestId: string;
  /** Completes once the device goes on with the request, which it is then done asking about. */
  readonly answered: Effect.Effect<void>;
  /** Called as the thread shows that the device asks. */
  readonly shows: () => void;
}

/** They said no in the thread or the Inbox: the device is then to stop asking. */
export interface DeclinedInChat {
  readonly kind: "refused";
  readonly why: "not-allowed-by-person";
  readonly declinedHere: true;
}

/** Shows that a device asks for as long as it does; it only ever answers with the person's no. */
export interface DeviceAsksInChat {
  readonly asks: (asked: AskedInChat, shown: ShownInChat) => Effect.Effect<DeclinedInChat>;
}

const isCall = (part: { readonly type: string }): part is DynamicToolUIPart =>
  part.type === "dynamic-tool";

/** What the person calls a device: "Mac" or "computer". */
export const machineOf = ({ hello }: OnlineDevice) =>
  hello.platform === "darwin" ? "Mac" : "computer";

const nameOf = ({ hello }: OnlineDevice) => {
  const name = revealHidden(hello.name ?? "").trim();
  return name === "" ? undefined : name;
};

const startsAsking = ({ device, requestId }: AskedInChat, { unasked }: ShownInChat) =>
  device.hello.asks === true
    ? device.client["device.asked"]({ requestId }).pipe(
        Effect.map(({ asking }) => asking),
        Effect.orElseSucceed(() => false),
      )
    : unasked === true
      ? Effect.succeed(false)
      : Effect.as(Effect.sleep(TAKEN_TO_ASK_AFTER), true);

/**
 * The device's asks as ordinary approvals of their thread, so its row, the sidebar, notifications and
 * the Inbox show them as any other. The person whose device it is may say no there. Nobody can say
 * yes there: that counts only on the device, which draws the exact request itself (`ApprovalReach`).
 */
export const makeDeviceAsksInChat = (
  runtimes: Pick<ThreadRuntimesShape, "liveMessages" | "requestApproval">,
): DeviceAsksInChat => {
  const rows = new Set<string>();

  const rowOf = (threadId: ThreadId, { tool, call }: ShownInChat) =>
    Effect.map(runtimes.liveMessages(threadId), (messages) => {
      const parts = messages.flatMap((message) => message.parts).filter(isCall);
      return parts.find(
        ({ input, state, toolCallId, toolName }) =>
          state === "input-available" &&
          !rows.has(toolCallId) &&
          (toolName === tool || toolName.endsWith(`__${tool}`)) &&
          Predicate.isObject(input) &&
          Object.entries(call).every(
            ([field, value]) => (input as Record<string, unknown>)[field] === value,
          ),
      )?.toolCallId;
    });

  const card = (asked: AskedInChat, shown: ShownInChat, toolUseId: string | undefined) => {
    const machine = machineOf(asked.device);
    const name = nameOf(asked.device);
    const place = asked.device.hello.asks === true;
    return runtimes.requestApproval(
      asked.threadId,
      { onDevice: asked.device.owner.id },
      {
        toolName: `mcp__gram__${shown.tool}`,
        displayName: shown.does,
        title: `${shown.does} on your ${machine}?`,
        input: shown.input,
        ...(shown.reason === undefined ? {} : { description: shown.reason }),
        allowWithheld: place
          ? `Allow it on your ${machine}, which shows exactly what is asked. Here you can only say no.`
          : `Allow it on your ${machine}, in the card over the app's window. Here you can only say no.`,
        onDevice: {
          requestId: asked.requestId,
          place,
          person: asked.device.owner.id,
          machine,
          ...(name === undefined ? {} : { name }),
        },
        shown: randomUUID(),
        ...(toolUseId === undefined ? {} : { toolUseId }),
        suggestions: [],
        scopes: ["once"],
      },
    );
  };

  return {
    asks: (asked, shown) =>
      Effect.gen(function* () {
        const over = Effect.andThen(asked.answered, Effect.never);
        if (!(yield* Effect.raceFirst(startsAsking(asked, shown), over)))
          return yield* Effect.never;
        const row = yield* rowOf(asked.threadId, shown);
        if (row !== undefined) rows.add(row);
        asked.shows();
        const answer = yield* Effect.raceFirst(
          card(asked, shown, row).pipe(Effect.orElseSucceed(() => undefined)),
          Effect.as(asked.answered, undefined),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (row !== undefined) rows.delete(row);
            }),
          ),
        );
        return answer?.decision === "deny" && answer.resolution?.origin === "user"
          ? { kind: "refused", why: "not-allowed-by-person", declinedHere: true }
          : yield* Effect.never;
      }),
  };
};
