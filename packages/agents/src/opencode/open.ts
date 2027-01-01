import {
  AgentUnavailable,
  AnswerUndelivered,
  GATEWAY_PROVIDER_ID,
  ModeRefused,
  type AgentEvent,
  type ModelRef,
  type PermissionMode,
  type ProfileId,
  type SlashCommand,
  type UserInput,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { realpath } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

import { APP_TOOLS_SERVER_NAME } from "../app-tools.ts";
import { refuseCommands } from "../commands-none.ts";
import type { AgentSession, OpenSessionOptions } from "../host.ts";
import { interruptNote, senderOf } from "../interruption.ts";
import { listsLeaveOut, narrowsMcp } from "../mcp-lists.ts";
import { gateLevel } from "../outward.ts";
import { outwardLogFor } from "../outward-log.ts";
import { asReadOnly } from "../read-only.ts";
import { type OpenCodeClient, OpenCodeRequestError, type OpenCodeSessionInfo } from "./client.ts";
import { commandIn, commandsOffered, COMPACT } from "./commands.ts";
import { openCodeConnectors } from "./connectors.ts";
import { promptOf } from "./files.ts";
import { asksPerson, seesEveryAct, sessionRules, type OpenCodeGate } from "./gate.ts";
import { isBehind, nextAfter, placeOf } from "./history.ts";
import { makeOpenCodeMapper } from "./mapper.ts";
import { openCodeMcpFor, type OpenCodeMcp } from "./mcp.ts";
import { makeOpenCodePermissions } from "./permissions.ts";
import { formOf, type OpenCodeEvent, type OpenCodeModelRef } from "./protocol.ts";
import type { OpenCodeServer } from "./server.ts";
import type { OpenCodeHostConfig } from "./session.ts";
import { makeSubagentRuns, setRulesThroughout, turnEnded } from "./subagents.ts";

/** OpenCode's own agents: `plan` reads and proposes, `build` does the work. */
export const agentFor = (mode: PermissionMode): string => (mode === "plan" ? "plan" : "build");

/** A Gram model id as OpenCode's model reference: `provider/model`, or the gateway's model. */
export const modelRefFor = (model: ModelRef | undefined): OpenCodeModelRef | undefined => {
  if (model === undefined || model.model === "") return undefined;
  const variant = model.variant === undefined ? {} : { variant: model.variant };
  if (model.profileId !== undefined)
    return { providerID: GATEWAY_PROVIDER_ID, id: model.model, ...variant };
  const slash = model.model.indexOf("/");
  if (slash <= 0) return undefined;
  return { providerID: model.model.slice(0, slash), id: model.model.slice(slash + 1), ...variant };
};

/** What tells one `opencode serve` of the host's from another. */
export const serverKey = (
  profileId: ProfileId | undefined,
  owner: string | undefined,
  mcp?: OpenCodeMcp,
) =>
  owner === undefined
    ? (profileId ?? "")
    : `${profileId ?? ""}\0${owner}${mcp === undefined ? "" : `\0${mcp.fingerprint}`}`;

/** The host's servers, as an opening session asks for them. */
export interface OpenCodeServers {
  readonly server: (
    profileId: ProfileId | undefined,
    tmpDir?: string,
    mcp?: OpenCodeMcp,
    owner?: string,
  ) => Effect.Effect<OpenCodeServer, AgentUnavailable>;
  /** Holds the server `key` names for a session, until `release`. */
  readonly own: (key: string) => void;
  readonly release: (key: string) => Promise<void>;
}

const unavailable = (message: string) => new AgentUnavailable({ agent: "opencode", message });
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => unavailable(`${what}: ${said(error)}`) });

export const real = (path: string): Promise<string> => realpath(path).catch(() => path);

const MOVE_WAIT_MS = 5_000;

const inFolder = async (
  client: OpenCodeClient,
  session: OpenCodeSessionInfo,
  directory: string,
): Promise<OpenCodeSessionInfo> => {
  const wanted = await real(directory);
  const isThere = async (info: OpenCodeSessionInfo) =>
    info.directory === undefined || (await real(info.directory)) === wanted;
  if (await isThere(session)) return session;
  await client.move(session.id, directory);
  const until = Date.now() + MOVE_WAIT_MS;
  while (Date.now() < until) {
    const now = await client.getSession(session.id);
    if (now !== undefined && (await isThere(now))) return now;
    await sleep(50);
  }
  throw new Error("OpenCode didn't move the session to this thread's folder");
};

const resume = (client: OpenCodeClient, options: OpenSessionOptions, resumeId: string) =>
  Effect.gen(function* () {
    const found = yield* attempt("Couldn't read the OpenCode session", () =>
      client.getSession(resumeId),
    );
    if (found === undefined)
      return yield* new AgentUnavailable({
        agent: "opencode",
        reason: "session-not-found",
        message: "Couldn't resume the OpenCode session: OpenCode doesn't have it.",
      });
    let drop: string | undefined;
    const { resumeAt } = options;
    if (resumeAt !== undefined) {
      const place = yield* attempt("Couldn't read the OpenCode session", () =>
        placeOf(client, resumeId, resumeAt),
      );
      if (place === undefined || place === "unknown")
        return yield* unavailable(`Couldn't go back in OpenCode: message ${resumeAt} not found.`);
      if (place === "unread")
        return yield* unavailable("Couldn't tell where the message to go back to is in OpenCode.");
      drop = nextAfter(place);
    }
    const session =
      options.fork === true
        ? yield* attempt("Couldn't fork the OpenCode session", () => client.fork(resumeId, drop))
        : found;
    const here = yield* attempt("Couldn't resume the OpenCode session", () =>
      inFolder(client, session, options.cwd),
    );
    return { session: here, drop: options.fork === true ? undefined : drop };
  });

/** Opens a session: an OpenCode session on one of the host's servers, with its own event stream. */
export const openOpenCode =
  (config: OpenCodeHostConfig, servers: OpenCodeServers) => (asked: OpenSessionOptions) =>
    Effect.gen(function* () {
      yield* refuseCommands("opencode", asked);
      if (
        asked.dreamFilesOnly === true ||
        (asked.confineWrites === true && asked.readOnly !== true)
      )
        return yield* unavailable(
          "OpenCode can't keep a session's writes, shell and network bounded.",
        );
      const { confineWrites: _confined, ...bounded } = asReadOnly(asked);
      const options: OpenSessionOptions =
        asked.readOnly === true ? { ...bounded, mcpAllowlist: [] } : asked;
      const profileId = options.model?.profileId;
      const gate: OpenCodeGate = {
        outward: gateLevel(options.outwardGate),
        connectors: options.gateConnectors === true,
        logs: options.outwardLog !== undefined,
      };
      const appTools = options.mcp !== undefined;
      const configured = (client: OpenCodeClient) =>
        attempt("Couldn't read which MCP servers OpenCode's config has", () =>
          client.configuredServers(options.cwd),
        );
      const theirs = narrowsMcp(options)
        ? yield* configured((yield* servers.server(profileId)).client)
        : [];
      const mcp = openCodeMcpFor(options, theirs);
      const owner =
        options.tmpDir ?? (mcp === undefined ? undefined : `\u0001thread:${options.threadId}`);
      const ownKey = owner === undefined ? undefined : serverKey(profileId, owner, mcp);
      if (ownKey !== undefined) {
        servers.own(ownKey);
        yield* Effect.addFinalizer(() => Effect.promise(() => servers.release(ownKey)));
      }
      const server = yield* servers.server(profileId, options.tmpDir, mcp, owner);
      const client: OpenCodeClient = server.client;
      if (narrowsMcp(options)) {
        const beyond = (yield* configured(client)).filter(
          (each) =>
            each.disabled !== true &&
            !(appTools && each.name === APP_TOOLS_SERVER_NAME) &&
            listsLeaveOut(options, each),
        );
        if (beyond.length > 0)
          return yield* unavailable(
            `OpenCode's own config gives it ${beyond.map(({ name }) => name).join(", ")}, which this thread's list of MCP servers leaves out and Gram couldn't turn off.`,
          );
      }

      const rulesIn = (mode: PermissionMode) =>
        sessionRules({
          mode,
          gate,
          readOnly: options.readOnly,
          asks: options.noBlockingAsk !== true,
          appTools,
          folders: [
            ...(options.additionalDirectories ?? []),
            ...(options.tmpDir === undefined ? [] : [options.tmpDir]),
          ],
        });
      let mode = options.permissionMode ?? "default";
      const model = modelRefFor(options.model);
      const { session, drop } =
        options.resumeId === undefined
          ? {
              session: yield* attempt("Couldn't start an OpenCode session", () =>
                client.createSession({
                  directory: options.cwd,
                  agent: agentFor(mode),
                  permissions: rulesIn(mode),
                  ...(model === undefined ? {} : { model }),
                }),
              ),
              drop: undefined,
            }
          : yield* resume(client, options, options.resumeId);
      if (options.resumeId !== undefined) {
        yield* attempt("Couldn't set the session's permissions", async () => {
          await setRulesThroughout(client, session.id, rulesIn(mode));
          await client.setAgent(session.id, agentFor(mode));
        });
        if (model !== undefined)
          yield* attempt("Couldn't set the session's model", () =>
            client.setModel(session.id, model),
          );
      }
      const { lastHeard } = options;
      const behind =
        options.resumeId !== undefined &&
        options.fork !== true &&
        options.resumeAt === undefined &&
        lastHeard !== undefined &&
        (yield* Effect.promise(() => isBehind(client, session.id, lastHeard).catch(() => false)));

      const events = yield* Queue.unbounded<AgentEvent>();
      const emit = (event: AgentEvent): void => void Queue.offerUnsafe(events, event);
      const log = outwardLogFor(options.outwardLog, "opencode");
      const permissions = makeOpenCodePermissions({
        client,
        sessionId: session.id,
        directory: options.cwd,
        gate,
        appTools,
        mode,
        machineHolds: config.machineHolds === true,
        log,
        emit,
        mapper: () => mapper,
      });
      const mapper = makeOpenCodeMapper({
        sessionId: session.id,
        newMessageId: config.newMessageId,
        connector: permissions.connector,
      });
      yield* Effect.promise(() => permissions.refreshServers().catch(() => undefined));
      yield* attempt("OpenCode can't ask in this project", () => permissions.clearSaved(session));
      if (drop !== undefined)
        yield* attempt("Couldn't go back in the OpenCode session", () =>
          client.revert(session.id, drop),
        );
      if (seesEveryAct(gate) && permissions.logs()) log.opened(true);

      let preamble: string | undefined;
      const { instructions } = options;
      const stale = (error: unknown): void => {
        if (error instanceof OpenCodeRequestError && error.status === 404) return;
        emit({
          type: "notice",
          level: "warning",
          message: `OpenCode kept this session's earlier instructions: ${said(error)}`,
        });
      };
      if (instructions !== undefined && instructions !== "")
        yield* Effect.promise(() =>
          client.setInstructions(session.id, instructions).catch((error: unknown) => {
            if (options.resumeId === undefined) preamble = instructions;
            else stale(error);
          }),
        );
      else if (options.resumeId !== undefined)
        yield* Effect.promise(() => client.clearInstructions(session.id).catch(stale));
      const commands: ReadonlyArray<SlashCommand> =
        options.readOnly === true
          ? []
          : commandsOffered(
              yield* Effect.promise(() => client.commands(options.cwd).catch(() => [])),
              asksPerson(gate),
            );
      emit({
        type: "identity",
        agentSessionId: session.id,
        model: options.model?.model ?? "",
        tools: [],
        commands,
      });
      let measured = false;
      const measure = (): void => {
        client.context(session.id).then(
          (context) => {
            measured = context?.limit !== undefined;
            mapper.window(context?.limit, context?.compactsAt);
          },
          () => undefined,
        );
      };
      measure();

      const helpers = makeSubagentRuns(session.id, emit);
      const children = new Map<string, Promise<boolean>>();
      const isHelper = (id: string): Promise<boolean> => {
        let known = children.get(id);
        if (known === undefined) {
          known = client.getSession(id).then(
            (info) => {
              const parent = info?.parentID;
              return parent !== undefined && (parent === session.id || isHelper(parent));
            },
            () => {
              children.delete(id);
              return false;
            },
          );
          children.set(id, known);
        }
        return known;
      };
      const requested = (event: OpenCodeEvent): void => {
        const from = event.data["sessionID"] ?? formOf(event.data["form"])?.sessionID;
        if (from === session.id || typeof from !== "string" || from === "") {
          permissions.saw(event, session.id);
          return;
        }
        void isHelper(from).then((helper) => {
          if (helper) permissions.saw(event, from);
        });
      };
      const heard = (event: OpenCodeEvent): void => {
        if (event.type === "server.connected") ready.resolve();
        if (/^(permission|form)\./.test(event.type)) {
          requested(event);
          return;
        }
        if (event.type === "mcp.status.changed" || event.type === "config.updated")
          permissions.refreshServers().catch(() => undefined);
        helpers.saw(event);
        const ended = turnEnded(event);
        if (ended !== undefined && ended !== session.id)
          void isHelper(ended).then(() => permissions.ended(ended));
        if (
          !measured &&
          event.type === "session.step.started" &&
          event.data["sessionID"] === session.id
        )
          measure();
        for (const out of mapper.map(event)) emit(out);
      };
      const abort = new AbortController();
      const ready = Promise.withResolvers<void>();
      const stopped = (reason: string): void => {
        for (const out of mapper.interrupted()) emit(out);
        emit({ type: "ended", reason });
      };
      const subscribed = client.subscribe(heard, abort.signal).then(
        () => {
          if (!abort.signal.aborted) stopped("OpenCode closed its event stream");
        },
        (error: unknown) => {
          ready.resolve();
          stopped(`OpenCode's events stopped: ${said(error)}`);
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          abort.abort();
          await subscribed;
        }),
      );
      yield* Effect.promise(() => Promise.race([ready.promise, sleep(5_000)]));
      if (options.resumeId !== undefined) {
        const [waiting, forms] = yield* Effect.promise(() =>
          Promise.all([
            client.permissions(session.id).catch(() => []),
            client.forms(session.id).catch(() => []),
          ]),
        );
        for (const permission of waiting)
          permissions.saw({ type: "permission.asked", data: { ...permission } }, session.id);
        for (const form of forms)
          permissions.saw({ type: "form.created", data: { form } }, session.id);
      }

      const quietly = (what: string, run: () => Promise<unknown>) =>
        Effect.promise(() =>
          run().then(
            () => undefined,
            (error: unknown) =>
              emit({ type: "notice", level: "error", message: `${what}: ${said(error)}` }),
          ),
        );
      const deliver = async (input: UserInput, how: { steer?: true; note?: string } = {}) => {
        await permissions.clearSaved(session);
        if (how.note !== undefined) await client.interrupt(session.id);
        const { text, files } = await promptOf(input);
        const sent = files.length === 0 ? {} : { files };
        const command =
          how.steer === true || how.note !== undefined ? undefined : commandIn(text, commands);
        if (how.steer !== true) mapper.prompted();
        if (command?.name === COMPACT) return client.compact(session.id);
        if (command !== undefined) {
          permissions.unseen();
          return client.command(session.id, command.name, command.rest, sent);
        }
        const first = preamble;
        const body = how.note === undefined ? text : `${text}\n\n${how.note}`;
        await client.prompt(session.id, first === undefined ? body : `${first}\n\n---\n\n${body}`, {
          ...sent,
          ...(how.steer === true ? { delivery: "steer" as const } : {}),
        });
        preamble = undefined;
      };
      const interruptAll = (ids: ReadonlyArray<string>) =>
        Promise.all(ids.map((id) => client.interrupt(id)));

      const given = new Set(Object.keys(mcp?.servers ?? {}));
      const leftOut = (name: string): boolean => {
        const known = theirs.find((each) => each.name === name);
        if (appTools && name === APP_TOOLS_SERVER_NAME) return false;
        if (known === undefined && given.has(name)) return false;
        return narrowsMcp(options) && listsLeaveOut(options, known ?? { name });
      };

      const agentSession: AgentSession = {
        events: Stream.fromQueue(events),
        ...(behind ? { behind: true as const } : {}),
        send: (input) =>
          Effect.promise(() =>
            deliver(input).catch((error: unknown) => {
              const message = `OpenCode didn't take the message: ${said(error)}`;
              emit({ type: "turnEnd", reason: "error", error: message });
              emit({ type: "status", status: "idle" });
            }),
          ),
        steer: (input, steerOptions) =>
          Effect.promise(() =>
            deliver(
              input,
              steerOptions?.interrupt === true
                ? { note: interruptNote(senderOf(input)) }
                : { steer: true },
            ),
          ),
        interrupt: quietly("OpenCode didn't stop", () =>
          interruptAll([session.id, ...helpers.running()]),
        ),
        stopTask: (taskId) =>
          helpers.running().includes(taskId)
            ? quietly("OpenCode didn't stop the subagent", () => interruptAll([taskId])).pipe(
                Effect.as(true),
              )
            : Effect.succeed(false),
        stopBackgroundTasks: Effect.suspend(() => {
          const running = helpers.running();
          return quietly("OpenCode didn't stop its subagents", () => interruptAll(running)).pipe(
            Effect.as(running.length),
          );
        }),
        respond: (requestId, answer) =>
          Effect.tryPromise({
            try: () => permissions.respond(requestId, answer),
            catch: (error) => new AnswerUndelivered({ message: said(error) }),
          }),
        setMode: (next) =>
          Effect.tryPromise({
            try: () =>
              permissions.changeMode(next, async () => {
                try {
                  await setRulesThroughout(client, session.id, rulesIn(next));
                  await client.setAgent(session.id, agentFor(next));
                } catch (error) {
                  await setRulesThroughout(client, session.id, rulesIn(mode))
                    .then(() => client.setAgent(session.id, agentFor(mode)))
                    .catch(() =>
                      emit({
                        type: "ended",
                        reason:
                          "OpenCode couldn't be put back in this thread's mode after a failed change.",
                      }),
                    );
                  throw error;
                }
                mode = next;
              }),
            catch: (error) =>
              new ModeRefused({
                mode: next,
                message: `OpenCode didn't change mode: ${said(error)}`,
              }),
          }).pipe(Effect.tap(() => Queue.offer(events, { type: "mode", mode: next }))),
        setModel: (next) => {
          const ref = modelRefFor(next);
          return ref === undefined
            ? Effect.void
            : quietly("OpenCode didn't change model", async () => {
                await client.setModel(session.id, ref);
                measure();
              });
        },
        connectors: openCodeConnectors({
          client,
          session: options,
          leftOut,
          shared: ownKey === undefined,
          changed: permissions.refreshServers,
        }),
        processId: Effect.succeed(server.pid),
      };
      return agentSession;
    });
