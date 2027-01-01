import {
  AgentKind,
  canonicalModelId,
  InvalidState,
  listedRow,
  type ModelRef,
  ReasoningVariant,
  type Thread,
  ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { mayReachThread, NOT_YOUR_MACHINE, ownersOf, RoutedFor } from "../host/ownership.ts";
import { mayActOnThread, NOT_YOUR_WORKSPACE } from "../host/workspace-owner.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { readOutbox } from "../orchestration/outbox.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { selectableModels } from "../runtime/model-efforts.ts";
import { NOTHING_RUNNING } from "../runtime/runtime-state.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { ActingPerson } from "./person.ts";
import { NOT_READABLE, ONLY_READS, privacyOf, readableByOf, readerMay } from "./readable-by.ts";
import { personOf } from "./thread-messages.ts";
import { isStartMode, THREAD_START_MODES } from "./thread-starts.ts";

/** What a thread runs on, as a person may choose it from outside; at least one field. */
export const ThreadSettings = Schema.Struct({
  /** Another agent to move the thread to, in a fresh session that is told what went before. */
  agent: Schema.optionalKey(AgentKind),
  /** A model of the thread's own agent, or of `agent`, which needs one. */
  model: Schema.optionalKey(
    Schema.Trim.check(Schema.isMinLength(1)).check(Schema.isMaxLength(200)),
  ),
  effort: Schema.optionalKey(ReasoningVariant),
  mode: Schema.optionalKey(Schema.String),
});
export type ThreadSettings = typeof ThreadSettings.Type;

const invalid = (message: string) => new InvalidState({ message });

const sameModel = (one: ModelRef, other: ModelRef) =>
  one.agent === other.agent &&
  one.model === other.model &&
  one.variant === other.variant &&
  one.speed === other.speed &&
  one.profileId === other.profileId;

const WORKING = {
  busy: "working",
  error: "The thread moves to its new agent once its turn has ended. Send this again then.",
} as const;
const SAVES_FIRST = {
  busy: "saving",
  error:
    "The orchestrator saves its memory before it moves to its new agent. Send this again in a minute.",
} as const;

/** Serves a thread's model, reasoning effort and permission mode to a person signed in outside. */
export const ThreadSettingsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const hosts = yield* AgentHosts;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const machines = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts))?.machines;
    const ownerOf = ownersOf(machines);
    const latestApplied = new Map<ThreadId, number>();
    const movedFor = new Map<
      ThreadId,
      {
        readonly revision: number;
        readonly saves: boolean;
        readonly modeBefore: Thread["mode"] | undefined;
      }
    >();
    const oneAtATime = makeKeyedLock<ThreadId>();

    const modelKeepingWhatItTakes = (
      current: ModelRef,
      { model, effort }: ThreadSettings,
      carried?: ModelRef["variant"],
    ) =>
      Effect.gen(function* () {
        const listed = yield* selectableModels(store, hosts, current.agent, current.profileId).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        const name = model ?? current.model;
        const row = listedRow(listed, name);
        if (model !== undefined && listed !== undefined && row === undefined)
          return yield* invalid(`${model} isn't available for ${current.agent}.`);
        if (effort !== undefined && row !== undefined && !row.efforts.includes(effort))
          return yield* invalid(
            row.efforts.length === 0
              ? `${name} has no reasoning effort setting.`
              : `${name} takes the efforts ${row.efforts.join(", ")}.`,
          );
        const held = current.variant;
        const variant =
          effort ??
          (held !== undefined && row !== undefined && !row.efforts.includes(held)
            ? undefined
            : held) ??
          (carried !== undefined && row?.efforts.includes(carried) ? carried : undefined);
        const { variant: _variant, speed, ...rest } = current;
        const next: ModelRef = {
          ...rest,
          model: model === undefined ? current.model : (canonicalModelId(listed, model) ?? model),
          ...(variant === undefined ? {} : { variant }),
          ...(speed === undefined
            ? {}
            : {
                speed:
                  speed === "fast" && row !== undefined && !row.speeds.includes("fast")
                    ? "standard"
                    : speed,
              }),
        };
        return next;
      });

    const settle = (thread: Thread, settings: ThreadSettings) =>
      Effect.gen(function* () {
        if (thread.transferredTo !== undefined)
          return yield* invalid("The thread was moved elsewhere, so this copy stays as it is.");
        const { mode } = settings;
        const asked =
          settings.model === undefined && settings.effort === undefined
            ? undefined
            : yield* modelKeepingWhatItTakes(thread.model, settings);
        const next = asked !== undefined && sameModel(asked, thread.model) ? undefined : asked;
        if (next !== undefined && orchestration !== undefined)
          yield* orchestration.checkModelChange(thread.id, next);
        if (isStartMode(mode)) {
          if (orchestration !== undefined) yield* orchestration.userChoseMode(thread.id);
          if (mode !== thread.mode) yield* runtimes.setMode(thread.id, mode);
        }
        if (next !== undefined)
          yield* runtimes
            .setModel(thread.id, next)
            .pipe(
              Effect.onError(() =>
                isStartMode(mode) && mode !== thread.mode
                  ? runtimes.setMode(thread.id, thread.mode).pipe(Effect.ignore)
                  : Effect.void,
              ),
            );
      });

    const handoffUnderWay = (workspaceId: WorkspaceId) =>
      store
        .getOutbox(workspaceId)
        .pipe(Effect.map((kept) => readOutbox(kept).state.handoff !== undefined));

    const atRest = (id: ThreadId) =>
      runtimes
        .status(id)
        .pipe(Effect.map((status) => NOTHING_RUNNING.has(status) || status === "ended"));

    const chooseMode = (thread: Thread, mode: Thread["mode"]) =>
      Effect.gen(function* () {
        if (orchestration !== undefined) yield* orchestration.userChoseMode(thread.id);
        if (mode !== thread.mode) yield* runtimes.setMode(thread.id, mode);
      });

    const restoreMode = (id: ThreadId, mode: Thread["mode"] | undefined) =>
      mode === undefined ? Effect.void : runtimes.setMode(id, mode).pipe(Effect.ignore);

    const moveOrchestrator = (
      thread: Thread,
      next: ModelRef,
      mode: Thread["mode"] | undefined,
      revision: number,
    ) =>
      Effect.gen(function* () {
        const { id, workspaceId } = thread;
        if (workspaceId === undefined || orchestration === undefined)
          return yield* invalid("This server runs no orchestration.");
        if (yield* handoffUnderWay(workspaceId)) return SAVES_FIRST;
        if (!(yield* atRest(id))) return WORKING;
        const saves = (yield* runtimes.switchNotePlan(id, true)).mode !== "limit";
        const before = movedFor.get(id);
        const again = before?.revision === revision ? before : undefined;
        const modeBefore = again?.modeBefore ?? (mode === undefined ? undefined : thread.mode);
        if (again !== undefined && (saves || !again.saves)) {
          yield* restoreMode(id, modeBefore);
          return yield* invalid(
            "The orchestrator stayed on its agent: it couldn't save its memory. The thread says why.",
          );
        }
        if (mode !== undefined) yield* chooseMode(thread, mode);
        yield* orchestration
          .handoff(workspaceId, "user", next, { checkpoint: saves, fresh: true })
          .pipe(Effect.onError(() => restoreMode(id, modeBefore)));
        movedFor.set(id, { revision, saves, modeBefore });
        return SAVES_FIRST;
      });

    const move = (thread: Thread, agent: AgentKind, settings: ThreadSettings, revision: number) =>
      Effect.gen(function* () {
        const { id } = thread;
        const { model } = settings;
        if (agent === thread.model.agent)
          return thread.workspaceId !== undefined &&
            thread.role === "orchestrator" &&
            (yield* handoffUnderWay(thread.workspaceId))
            ? SAVES_FIRST
            : yield* settle(thread, settings);
        if (model === undefined)
          return yield* invalid("Name a model of the agent the thread moves to.");
        if (thread.transferredTo !== undefined)
          return yield* invalid("The thread was moved elsewhere, so this copy stays as it is.");
        const next = yield* modelKeepingWhatItTakes(
          { agent, model },
          settings,
          thread.model.variant,
        );
        if (orchestration !== undefined) yield* orchestration.checkModelChange(id, next);
        const mode = isStartMode(settings.mode) ? settings.mode : undefined;
        if (thread.role === "orchestrator")
          return yield* moveOrchestrator(thread, next, mode, revision);
        if (!(yield* atRest(id))) return WORKING;
        if ((yield* runtimes.status(id)) === "ended")
          return yield* invalid("The thread has ended, so it can't move to another agent.");
        if (thread.parked && (yield* store.listQueue(id)).length > 0)
          return yield* invalid(
            "Messages wait in this archived thread for its old agent. Unarchive it first.",
          );
        if (mode !== undefined) yield* chooseMode(thread, mode);
        if (thread.parked) yield* runtimes.updateThread(id, (t) => ({ ...t, parked: false }));
        return yield* runtimes.startFreshOn(id, next).pipe(
          Effect.as(undefined),
          Effect.onError(() =>
            Effect.gen(function* () {
              yield* restoreMode(id, mode === undefined ? undefined : thread.mode);
              if (thread.parked)
                yield* runtimes
                  .updateThread(id, (t) => ({ ...t, parked: true }))
                  .pipe(Effect.ignore);
            }),
          ),
          Effect.catchTag("InvalidState", (refused) =>
            Effect.gen(function* () {
              if (!(yield* atRest(id))) return WORKING;
              return yield* refused;
            }),
          ),
        );
      });

    yield* inbound.route("POST", "thread-settings", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const asked = body?.["threadId"];
        if (typeof asked !== "string" || asked === "")
          return refusal(400, "`threadId` is a thread's id");
        const revision = body?.["revision"];
        if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
          return refusal(400, "`revision` is a whole number that grows with each choice");
        const decoded = Schema.decodeUnknownOption(ThreadSettings)(body?.["settings"], {
          onExcessProperty: "error",
        });
        if (Option.isNone(decoded) || Object.keys(decoded.value).length === 0)
          return refusal(
            400,
            "`settings` takes `agent`, `model`, `effort` and `mode`, at least one",
          );
        const settings = decoded.value;
        if (settings.mode !== undefined && !isStartMode(settings.mode))
          return refusal(400, `\`mode\` is one of ${THREAD_START_MODES.join(", ")}`);
        const id = ThreadId.make(asked);
        return yield* Effect.gen(function* () {
          const thread = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
          const reader = { subject: person.id };
          if (thread === undefined || !readerMay(reader, privacyOf(id)))
            return refusal(404, NOT_READABLE);
          if (!readerMay(reader, readableByOf(id))) return refusal(409, ONLY_READS);
          if (!(yield* mayReachThread(store.getThread, ownerOf, id)))
            return refusal(409, NOT_YOUR_MACHINE);
          if (!(yield* mayActOnThread(store, id))) return refusal(409, NOT_YOUR_WORKSPACE);
          const changed = yield* oneAtATime.withLock(
            id,
            Effect.gen(function* () {
              if (revision <= (latestApplied.get(id) ?? 0)) return false;
              const now = yield* store.getThread(id);
              const { agent } = settings;
              const wait =
                agent === undefined
                  ? yield* settle(now, settings)
                  : yield* move(now, agent, settings, revision);
              if (wait !== undefined) return wait;
              latestApplied.set(id, revision);
              return true;
            }),
          );
          if (typeof changed === "object") return answer(changed, 409);
          if (!changed) return answer({ changed: false });
          yield* store
            .appendActorEvents(
              actorEventsOf(
                person,
                "thread.settings",
                { threadId: id, fields: Object.keys(settings).toSorted() },
                Date.now(),
              ),
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logError("thread settings: who changed them could not be kept", cause),
              ),
            );
          return answer({ changed: true });
        }).pipe(
          Effect.provideService(ActingPerson, person.id),
          Effect.provideService(RoutedFor, { person: person.id }),
          Effect.catch((error) =>
            Effect.succeed(
              error._tag === "ThreadNotFound"
                ? refusal(404, NOT_READABLE)
                : refusal(409, error.message),
            ),
          ),
        );
      }),
    );
  }),
);
