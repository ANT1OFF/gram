import { MessageId, PermissionMode, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import { makeAntigravityHost } from "../antigravity/session.ts";
import { makeGrokHost } from "../grok/session.ts";
import type { OutwardGate } from "../host.ts";
import type { StartAcpAgent } from "./connection.ts";

type AcpKind = "antigravity" | "grok";

const ACTIONS = [
  { id: "push", command: "git push origin feature", irreversible: false },
  { id: "pr", command: "gh pr create", irreversible: false },
  { id: "merge", command: "gh pr merge 1", irreversible: true },
  { id: "force-push", command: "git push --force origin feature", irreversible: true },
  { id: "close", command: "gh pr close 1", irreversible: true },
  { id: "release", command: "gh release create v1", irreversible: true },
  { id: "workflow", command: "gh workflow run example.yml", irreversible: true },
  { id: "repo-delete", command: "gh repo delete example/demo", irreversible: true },
  { id: "external-merge", tool: "merge_pr", kind: "other" },
  { id: "external-send", tool: "send_message", kind: "fetch" },
] as const;

const actionCall = (agent: AcpKind, action: (typeof ACTIONS)[number]) =>
  "command" in action
    ? {
        toolCallId: action.id,
        kind: "execute",
        ...(agent === "antigravity"
          ? { name: "run_command", rawInput: { CommandLine: action.command } }
          : { rawInput: { command: action.command } }),
      }
    : {
        toolCallId: action.id,
        kind: action.kind,
        ...(agent === "antigravity"
          ? {
              name: "call_mcp_tool",
              rawInput: { ServerName: "example", ToolName: action.tool, Arguments: {} },
            }
          : { rawInput: { tool_name: `example__${action.tool}`, tool_input: {} } }),
      };

const observe = (agent: AcpKind, outwardGate: OutwardGate, permissionMode: PermissionMode) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const cards: Array<string> = [];
        const outcomes: Array<unknown> = [];
        const start = ({ handlers }: StartAcpAgent) => ({
          request: async (method: string) => {
            if (method === "initialize") return { agentInfo: { version: "1.6.0" } };
            if (method === "session/new") return { sessionId: "session" };
            if (method !== "session/prompt") return {};
            for (const action of ACTIONS) {
              const answer = await handlers.request("session/request_permission", {
                sessionId: "session",
                toolCall: actionCall(agent, action),
                options: [
                  { optionId: "once", kind: "allow_once" },
                  ...(agent === "grok" ? [{ optionId: "always", kind: "allow_always" }] : []),
                  { optionId: "deny", kind: "reject_once" },
                ],
              });
              outcomes.push(answer);
            }
            return { stopReason: "end_turn" };
          },
          notify: () => {},
          ended: new Promise<string>(() => {}),
          pid: 1,
          stop: async () => {},
        });
        const config = {
          binary: Effect.succeed("synthetic-acp"),
          env: Effect.succeed({}),
          start,
          newMessageId: () => MessageId.make("m"),
        };
        const host = yield* agent === "antigravity"
          ? makeAntigravityHost({ ...config, args: Effect.succeed([]) })
          : makeGrokHost(config);
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/synthetic-acp-work",
          outwardGate,
          permissionMode,
          sharedMcpServers: [{ type: "http", name: "example", url: "https://mcp.example.test" }],
        });
        yield* session.send({ text: "exercise permissions" });
        yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turnEnd"),
          Stream.runForEach((event) => {
            if (event.type !== "request" || event.request.kind !== "approval") return Effect.void;
            cards.push(event.request.toolUseId ?? "");
            const lasting = agent === "grok" && event.request.toolUseId === "merge";
            expect(event.request.scopes).not.toContain("always");
            return session.respond(event.request.id, {
              kind: "approval",
              ...(lasting
                ? { decision: "allow", scope: "always" }
                : { decision: "deny", scope: "once" }),
            });
          }),
        );
        return { cards, outcomes };
      }),
    ),
  );

const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

describe.each(["antigravity", "grok"] as const)("%s under the outward gate", (agent) => {
  const cases = (["all", "irreversible"] as const).flatMap((gate) =>
    PermissionMode.literals.map((mode) => ({ gate, mode })),
  );

  it.each(cases)(
    "$gate in $mode applies only to the ACP requests Gram receives",
    async ({ gate, mode }) => {
      const { cards, outcomes } = await observe(agent, gate, mode);
      const answersItself = mode === "auto" || mode === "bypassPermissions";
      const denied = mode === "dontAsk";
      const expectedCards = ACTIONS.filter((action) => {
        if (denied) return false;
        if (!answersItself) return true;
        if ("command" in action) return gate === "all" || action.irreversible;
        return agent === "antigravity";
      }).map(({ id }) => id);
      expect(cards).toEqual(expectedCards);
      expect(outcomes).toEqual(
        ACTIONS.map(({ id }) =>
          selected(
            expectedCards.includes(id)
              ? agent === "grok" && id === "merge"
                ? "once"
                : "deny"
              : denied
                ? "deny"
                : "once",
          ),
        ),
      );
    },
  );
});
