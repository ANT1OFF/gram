import { describeClaudeEntry, type OpenSessionOptions, SteerUnconfirmed } from "@gram/agents";
import {
  type AgentCapabilities,
  type AgentKind,
  type AgentModel,
  AppToolError,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { McpCliShape } from "../connectors/mcp-cli.ts";

export const FAKE_CAPABILITIES: AgentCapabilities = {
  fork: true,
  rewind: "history",
  steer: true,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once", "session", "always"],
  userQuestions: true,
  costReporting: true,
  perTurnModel: true,
  reasoningEffort: false,
  listSessions: false,
  subagentStreams: false,
  stopTasks: true,
};

/** What a fake `kind` can do: all of `FAKE_CAPABILITIES`, but Antigravity can't rewind. */
export const fakeCapabilities = (kind: AgentKind): AgentCapabilities =>
  kind === "antigravity" ? { ...FAKE_CAPABILITIES, rewind: "none" } : FAKE_CAPABILITIES;

export const FAKE_MODELS: ReadonlyArray<AgentModel> = [
  { id: "fake-opus", displayName: "Fake Opus (echo)", supportsEffort: false, isDefault: true },
  { id: "fake-haiku", displayName: "Fake Haiku (echo)", supportsEffort: false },
];

/** What a fake session's `steer` dies with when set to fail: a refusal, or `SteerUnconfirmed`. */
export const rejectedSteer = (fails: true | "unconfirmed") =>
  fails === "unconfirmed"
    ? new SteerUnconfirmed({ message: "The agent may or may not have taken it." })
    : new Error("the agent rejected the steer");

/** Runs a tool that a session on a machine of its own has from the server it serves. */
export const runServedTool = (
  served: OpenSessionOptions["remoteAppTools"],
  name: string,
  input: unknown,
) =>
  served?.tools.some((each) => each.name === name) === true
    ? Effect.promise((signal) => served.call(name, input, signal)).pipe(
        Effect.flatMap((result) =>
          result.isError === true
            ? Effect.fail(new AppToolError({ tool: name, message: JSON.stringify(result.content) }))
            : Effect.succeed(result.content),
        ),
      )
    : Effect.fail(new AppToolError({ tool: name, message: `unknown tool ${name}` }));

/** Server name → scope, shared by `makeFakeMcpCli` and the fake sessions. */
export type FakeMcpServers = Map<string, string>;

/** `claude mcp add-json` / `remove` over `servers`, so the echo fake can add a server and list it. */
export const makeFakeMcpCli = (servers: FakeMcpServers): McpCliShape => {
  const entries = new Map<string, unknown>();
  return {
    configured: () =>
      Effect.sync(() =>
        [...servers].flatMap(([name, scope]) => {
          const description = describeClaudeEntry(entries.get(name));
          return description === undefined ? [] : [{ name, scope, ...description }];
        }),
      ),
    run: (args) =>
      Effect.sync(() => {
        const [, command, ...rest] = args;
        const at = rest.indexOf("--scope");
        const scope = at === -1 ? undefined : rest[at + 1];
        const name = rest.filter((_, i) => at === -1 || (i !== at && i !== at + 1))[0] ?? "";
        if (command === "add-json") {
          if (servers.has(name)) {
            return { status: 1, stdout: "", stderr: `MCP server ${name} already exists` };
          }
          servers.set(name, scope ?? "local");
          entries.set(name, JSON.parse(rest.at(-1) ?? "{}"));
          return {
            status: 0,
            stdout: `Added MCP server ${name} to ${scope ?? "local"} config`,
            stderr: "",
          };
        }
        if (command === "remove") {
          if (!servers.delete(name)) {
            return { status: 1, stdout: "", stderr: `No MCP server found with name: ${name}` };
          }
          return { status: 0, stdout: `Removed MCP server ${name}`, stderr: "" };
        }
        return { status: 1, stdout: "", stderr: `unknown command: ${command}` };
      }),
  };
};
