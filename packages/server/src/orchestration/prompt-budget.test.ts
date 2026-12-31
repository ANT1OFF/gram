// What each role costs before it reads a word of its task, measured as its sessions load it.
//
// A session opens with its system prompt and its Gram tools, but not every tool in full: Claude
// Code loads the core tools (`CORE_APP_TOOLS`, marked `alwaysLoad`) up front and lists every other
// tool by name only, fetching its definition through tool search when the agent asks for it. Codex
// keeps all MCP tools behind its `tool_search`. OpenCode, Grok and Antigravity, and Claude with tool
// search off (`ENABLE_TOOL_SEARCH=false`: `toolSearchOn`), load every tool in
// full. So the budget is four caps per role, each protecting one thing:
//
// - Up-front (`UP_FRONT`): what a session on a harness that defers spends at every open: the
//   longest prompt, the core tools in full, and one `mcp__gram__<name>` line per deferred tool.
//   Codex is counted the same way, which is more than it spends. This is the cap that holds the
//   cost of opening a session: prompt lines and core tools share it.
// - Per tool (`PER_TOOL`): any one tool's definition, which a session spends when it fetches it.
//   A deferred tool's description can grow without cutting a role prompt, up to this cap.
// - Tool count (`TOOL_COUNT`): how many tools a role is bound with, since each adds a name up
//   front and a definition in full where nothing is deferred.
// - Core (`CORE_TOOLS`, `CORE`): how many tools load up front, and their size for each role, so the
//   core set can't grow at the prompt's expense or unnoticed.
// - Full (`FULL`): where nothing is deferred, the longest prompt and every tool in full. A loose
//   ceiling, about 5% over, so a session that loads everything can't grow unnoticed; the four
//   caps above hold the rest.
//
// Characters rather than tokens: no tokenizer is a dependency, and the ratio moves little. Each
// limit sits a stated margin over the size measured when it was set, so nothing grows without
// anyone deciding it should. Lower a limit when its text shrinks; raise one only on purpose, in
// the change that needs the room, and say so there. The single total this replaced, and why each
// of its raises was made, is in this file's history up to 2026-12-10.
import { describe, expect, it } from "@effect/vitest";
import { listedInputSchema } from "@gram/agents";
import { appToolName, CORE_APP_TOOLS } from "@gram/agents/claude";
import type { AgentKind, Autonomy, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { WrapUpAppToolsLive } from "../app-tools/wrap-up-tool.ts";
import { hasGit } from "../git/test-repo.ts";
import { plainPrompt, rolePrompt, workerPrompt } from "./prompt.ts";
import { makeWorld, withServer } from "./test-harness.ts";

type Role = "orchestrator" | "worker" | "plain";
const ROLES: ReadonlyArray<Role> = ["orchestrator", "worker", "plain"];

/**
 * Set on 2026-12-10 at about 3% over what was measured then, with `wrap_up` counted (the single
 * total never had it): orchestrator 15,290 + 3,910 + 1,491 = 20,691; worker 6,936 + 5,906 + 1,256
 * = 14,098; plain 422 + 5,906 + 778 = 7,106. Each is the Codex prompt, the longer one.
 *
 * Raised on 2026-12-29, about 2% over 22,286, 14,954 and 8,257: What's next and one request per
 * thing for the orchestrator, the likeliest reading for a worker, how to work with the user for a
 * plain thread, which had nothing on it, and a `wait_on_user` that says how an item ends itself.
 */
const UP_FRONT: Readonly<Record<Role, number>> = {
  orchestrator: 22_700,
  worker: 15_250,
  plain: 8_450,
};

/**
 * Any one tool's name, description and listed input schema. The largest tools measured on
 * 2026-12-10, besides `spawn_worker`: `schedule_wake` 2,546, `wrap_up` 1,776, `merge_when_ready`
 * 1,725, `list_workers` 1,682.
 */
const PER_TOOL = 3_000;

/** Held at their size on 2026-12-10, over `PER_TOOL`: split or trim one before it grows. */
const PER_TOOL_HELD: Readonly<Record<string, number>> = {
  spawn_worker: 4_400,
};

/** Measured on 2026-12-10 at 68, 61 and 42; about 5% over. */
const TOOL_COUNT: Readonly<Record<Role, number>> = {
  orchestrator: 72,
  worker: 64,
  plain: 44,
};

/**
 * `CORE_APP_TOOLS`: a tool moved in takes one moved out, or a raise. 11 on 2026-12-10; 12 for
 * `message_user`, which is how an orchestrator, or a thread whose profile has `replies: "sent"`,
 * answers, so it can't wait behind tool search. No other thread is bound with it (`SENT_REPLIES`), so none pays for it.
 */
const CORE_TOOLS = 12;

/**
 * What a thread that sends its answers may add to its role's limits: `message_user`'s definition,
 * 443 on 2026-12-29, which also says what to lead with.
 */
const SENT_REPLIES = 460;

/** The core tools a role is bound with, in full: 4,244, 6,264 and 6,264 on 2026-12-29. */
const CORE: Readonly<Record<Role, number>> = {
  orchestrator: 4_350,
  worker: 6_400,
  plain: 6_400,
};

/**
 * The longest prompt and every tool in full, where nothing is deferred. Measured on 2026-12-10
 * at 60,054, 42,579 and 23,789 (the Claude prompt, the longest of those harnesses'), and on
 * 2026-12-29 at 63,680, 45,164 and 25,360, with `suggest_next` and what `UP_FRONT` names.
 */
const FULL: Readonly<Record<Role, number>> = {
  orchestrator: 65_000,
  worker: 46_000,
  plain: 26_000,
};

/** Harnesses whose sessions load only the core tools up front (see the header). */
const DEFERS: ReadonlyArray<AgentKind> = ["claude", "codex"];
/** Harnesses, and Claude with tool search off, that load every tool in full. */
const LOADS_ALL: ReadonlyArray<AgentKind> = ["claude", "opencode", "grok", "antigravity"];

const AUTONOMIES: ReadonlyArray<Autonomy> = ["supervised", "publish", "full"];

/** A role's system prompt for synthetic names, at one level and harness. */
const promptOf = (role: Role, autonomy: Autonomy, agent: AgentKind): string => {
  switch (role) {
    case "orchestrator":
      return rolePrompt({
        workspaceName: "Shop",
        projects: [
          { name: "shop", root: "/work/shop", home: true },
          { name: "warehouse", root: "/work/warehouse", home: false },
        ],
        autonomy,
        agent,
        gated: true,
        sendsReplies: true,
        workerMachines: "Example hosted server",
      });
    case "worker":
      return workerPrompt({
        feature: "mail-trigger",
        orchestratorTitle: "Orchestrator · Shop",
        alsoIn: [
          { project: "warehouse", path: "/work/warehouse-mail", branch: "feat/mail-trigger" },
        ],
        autonomy,
        agent,
        gated: true,
        ownMachine: true,
        sharedMachine: true,
      });
    case "plain":
      return plainPrompt({ agent }) ?? "";
  }
};

/** The longest system prompt a role gets over every level and the given harnesses, and where. */
const longestPrompt = (
  role: Role,
  agents: ReadonlyArray<AgentKind>,
): { readonly size: number; readonly where: string } =>
  agents
    .flatMap((agent) =>
      AUTONOMIES.map((autonomy) => ({
        size: promptOf(role, autonomy, agent).length,
        where: `${agent}, ${autonomy}`,
      })),
    )
    .reduce((longest, next) => (next.size > longest.size ? next : longest));

const n = (value: number) => value.toLocaleString("en-US");

interface Measured {
  readonly name: string;
  /** Name, description and listed input schema, as a session gets the tool in full. */
  readonly size: number;
  /** What a session that defers it lists of it up front. */
  readonly stub: number;
  readonly core: boolean;
}

const sum = (tools: ReadonlyArray<Measured>, of: (tool: Measured) => number) =>
  tools.reduce((total, tool) => total + of(tool), 0);

const largest = (tools: ReadonlyArray<Measured>, count: number) =>
  tools
    .toSorted((a, b) => b.size - a.size)
    .slice(0, count)
    .map((tool) => `${tool.name} ${n(tool.size)}`)
    .join(", ");

/** Every cap a role is over, each naming its measure, by how much, and what counts toward it. */
const overruns = (role: Role, tools: ReadonlyArray<Measured>): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const over = (measure: string, value: number, cap: number, counts: string) => {
    if (value > cap) {
      out.push(
        `${role} · ${measure}: ${n(value)}, ${n(value - cap)} over its cap of ${n(cap)}. ${counts}`,
      );
    }
  };
  const core = tools.filter((tool) => tool.core);
  const deferred = tools.filter((tool) => !tool.core);
  const coreSize = sum(core, (tool) => tool.size);
  const stubs = sum(deferred, (tool) => tool.stub);
  const coreCounts = `core tools ${n(coreSize)} (${core.length}, \`CORE_APP_TOOLS\`: ${largest(core, core.length)})`;

  const upFront = longestPrompt(role, DEFERS);
  over(
    "up-front",
    upFront.size + coreSize + stubs,
    UP_FRONT[role],
    `Counts the longest prompt ${n(upFront.size)} (${upFront.where}) + ${coreCounts} + deferred tools' names ${n(stubs)} (${deferred.length} lines of \`mcp__gram__<name>\`). Cut the prompt or a core tool, or move one out of the core set.`,
  );
  for (const tool of tools) {
    const cap = PER_TOOL_HELD[tool.name] ?? PER_TOOL;
    over(
      `per tool, ${tool.name}`,
      tool.size,
      cap,
      `Counts its name, description and listed input schema. Leave what a playbook or the tool's result can say to them.`,
    );
  }
  over(
    "tool count",
    tools.length,
    TOOL_COUNT[role],
    `Counts every tool the role is bound with (${core.length} core, ${deferred.length} deferred).`,
  );
  over(
    "core",
    coreSize,
    CORE[role],
    `Counts the ${coreCounts}. Cut a core tool, or move one out of the core set.`,
  );
  const full = longestPrompt(role, LOADS_ALL);
  const fullTools = sum(tools, (tool) => tool.size);
  over(
    "full, where nothing is deferred",
    full.size + fullTools,
    FULL[role],
    `Counts the longest prompt ${n(full.size)} (${full.where}) + every tool in full ${n(fullTools)} (${tools.length}; largest ${largest(tools, 5)}).`,
  );
  return out;
};

describe("core tool set", () => {
  it("holds the core set to its size", () => {
    expect(
      CORE_APP_TOOLS.size,
      `CORE_APP_TOOLS lists ${CORE_APP_TOOLS.size} tools, over its cap of ${CORE_TOOLS}: ${[...CORE_APP_TOOLS].join(", ")}`,
    ).toBeLessThanOrEqual(CORE_TOOLS);
  });
});

describe.skipIf(!hasGit)("prompt size budget", () => {
  it.effect("keeps what each role loads at open, and each tool, within its limits", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          // Sessions get `wrap_up`, a core tool, from the server's own layer.
          yield* Layer.build(WrapUpAppToolsLive);
          const registry = yield* AppToolRegistry;
          const toolsOf = (from: Pick<typeof registry, "forThread">, role: Role) =>
            from.forThread("caller" as ThreadId, role).map((tool) => ({
              name: tool.descriptor.name,
              size:
                tool.descriptor.name.length +
                tool.descriptor.description.length +
                JSON.stringify(listedInputSchema(Schema.toJsonSchemaDocument(tool.input).schema))
                  .length,
              stub: appToolName(tool.descriptor.name).length + 1,
              core: CORE_APP_TOOLS.has(tool.descriptor.name),
            }));
          const failures = ROLES.flatMap((role) => overruns(role, toolsOf(registry, role)));
          expect(failures, failures.join("\n\n")).toEqual([]);

          const replying = registry.replying;
          if (replying === undefined) throw new Error("the registry binds no sent replies");
          for (const role of ROLES) {
            const usual = new Set(toolsOf(registry, role).map((tool) => tool.name));
            const added = toolsOf(replying, role).filter((tool) => !usual.has(tool.name));
            expect(added.map((tool) => tool.name)).toEqual(["message_user"]);
            expect(sum(added, (tool) => tool.size)).toBeLessThanOrEqual(SENT_REPLIES);
          }
        }),
      );
    }),
  );
});
