import { describe, expect, it } from "@effect/vitest";
import { type AgentKind, HOST_PROTOCOL_VERSION, HostId, type ThreadId } from "@gram/contracts";
import { type HostHello, type HostSessionOpen, hostServes } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  HOST_REFUSES_COMMANDS,
  hostCommandsFrom,
  unservedReason,
  withoutCommands,
} from "./commands-none.ts";
import { HOST_CAPABILITIES, HOST_FEATURES, type HostService } from "./protocol.ts";
import { HOST_NO_COMMANDS_MISSING, HOST_RUNS_NO_COMMANDS, openRefusal } from "./session-gates.ts";
import { codexMachineWith, layer, THREAD } from "./sessions.testing.ts";

const hello: HostHello = {
  protocol: HOST_PROTOCOL_VERSION,
  hostId: HostId.make("m-0123"),
  capabilities: HOST_CAPABILITIES,
  features: HOST_FEATURES,
  platform: "linux",
  pid: 1,
};
const request = (more: Partial<HostSessionOpen> = {}): HostSessionOpen => ({
  handle: "h",
  agent: "claude",
  threadId: "t" as ThreadId,
  cwd: "/work",
  ...more,
});

/** A host whose every part records that it ran, so a refusal is one that never reached it. */
const recording = () => {
  const ran: Array<string> = [];
  const opened: Array<HostSessionOpen> = [];
  const does = (name: string) => () => {
    ran.push(name);
    return Effect.void;
  };
  const host = {
    hello,
    terminals: { terminals: { open: does("terminal"), input: does("input") } },
    sessions: {
      open: (asked: HostSessionOpen) => {
        opened.push(asked);
        return Effect.succeed({ addDirectories: true });
      },
    },
    repos: { ensure: does("clone") },
    worktrees: { create: does("create"), restore: does("restore"), remove: does("remove") },
    worktreeHooks: { inspect: does("hooks"), run: does("hook") },
    jobs: { running: () => 1, observe: does("observe"), start: does("job"), wait: does("wait") },
    checks: { run: does("check") },
    loopback: { open: () => Stream.fromEffect(does("loopback")()), send: does("send") },
    stop: { keep: does("keep"), restore: does("restore") },
  } as unknown as HostService;
  return { ran, opened, host: withoutCommands(host) };
};

describe("GRAM_HOST_COMMANDS", () => {
  it("is none or unset, and never anything else", () => {
    expect(hostCommandsFrom(undefined)).toEqual({ none: false });
    expect(hostCommandsFrom(" ")).toEqual({ none: false });
    expect(hostCommandsFrom("none")).toEqual({ none: true });
    for (const value of ["None", "off", "0", "none,all"])
      expect(hostCommandsFrom(value)).toHaveProperty("error");
  });
});

describe("a host that runs no commands", () => {
  it.effect("refuses all that would run one, whatever it is asked", () =>
    Effect.gen(function* () {
      const { host, ran } = recording();
      // Each is refused before it reads what it was asked, so what that is doesn't matter here.
      const asked = undefined as never;
      const refused: ReadonlyArray<Effect.Effect<unknown, { readonly message: string }>> = [
        host.terminals.terminals.open(asked, asked),
        host.repos.ensure(asked),
        host.worktrees.create(asked),
        host.worktrees.restore(asked),
        host.worktreeHooks!.inspect(asked),
        host.worktreeHooks!.run(asked),
        host.jobs!.start(asked),
        host.jobs!.wait(asked),
        host.jobs!.observe!(asked),
        host.checks!.run(asked),
        host.stop!.restore!(asked),
        Stream.runDrain(host.loopback!.open(asked, asked, asked)),
      ];
      for (const each of refused)
        expect((yield* Effect.flip(each)).message).toBe(HOST_REFUSES_COMMANDS);
      yield* host.terminals.terminals.input(asked, asked);
      expect(yield* host.openPorts!([])).toEqual([]);
      expect(ran).toEqual([]);
    }),
  );

  it.effect("opens a session held to none and a side chat, and no other", () =>
    Effect.gen(function* () {
      const { host, opened } = recording();
      const held = yield* host.sessions.open(request({ commands: "none" }));
      expect(held.addDirectories).toBe(false);
      yield* host.sessions.open(request({ readOnly: true, sideOf: "t" as ThreadId }));
      expect(opened.map((each) => each.commands)).toEqual(["none", "none"]);
      for (const more of [
        {},
        { agent: "codex" as AgentKind, commands: "none" as const },
        { agent: "grok" as AgentKind, readOnly: true },
        { commands: "none" as const, dreamFilesOnly: true as const },
      ])
        expect((yield* Effect.flip(host.sessions.open(request(more)))).message).toBe(
          HOST_RUNS_NO_COMMANDS,
        );
      expect(opened).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it("says so in its hello, which the server reads before it asks", () => {
    const { host } = recording();
    expect(hostServes(host.hello, "runs-no-commands")).toBe(true);
    expect(hostServes(hello, "runs-no-commands")).toBe(false);
    for (const feature of [
      "worker-jobs",
      "worktree-hooks",
      "loopback-tunnels",
      "open-ports",
    ] as const)
      expect(hostServes(host.hello, feature), feature).toBe(false);
    expect(host.hello.capabilities).not.toContain("checks");
    expect(openRefusal(host.hello, request())).toBe(HOST_RUNS_NO_COMMANDS);
    expect(unservedReason(host.hello, "older")).toBe(HOST_REFUSES_COMMANDS);
    expect(unservedReason(hello, "older")).toBe("older");
    expect(openRefusal(host.hello, request({ commands: "none" }))).toBeUndefined();
    expect(openRefusal(host.hello, request({ readOnly: true }))).toBeUndefined();
    expect(openRefusal(hello, request({ commands: "none" }))).toBeUndefined();
    const older = {
      ...hello,
      features: HOST_FEATURES.filter((feature) => feature !== "no-command-sessions"),
    };
    expect(openRefusal(older, request({ commands: "none" }))).toBe(HOST_NO_COMMANDS_MISSING);
    expect(openRefusal(older, request())).toBeUndefined();
  });
});

describe("a session that runs no commands, on a joined machine", () => {
  it.live("is opened as one there, and as any other where its thread may run them", () =>
    Effect.gen(function* () {
      const { onHost, agent } = yield* codexMachineWith(HOST_FEATURES, "claude");
      yield* agent.open({ threadId: THREAD, cwd: "/work", browser: false, commands: "none" });
      yield* agent.open({ threadId: THREAD, cwd: "/work", browser: false });
      expect(onHost.opened.map((each) => each.commands)).toEqual(["none", undefined]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("is refused by a host that would drop that, and opens nowhere else", () =>
    Effect.gen(function* () {
      const { onHost, inServer, agent } = yield* codexMachineWith(
        HOST_FEATURES.filter((feature) => feature !== "no-command-sessions"),
        "claude",
      );
      const error = yield* agent
        .open({ threadId: THREAD, cwd: "/work", browser: false, commands: "none" })
        .pipe(Effect.scoped, Effect.flip);
      expect(error.message).toBe(`On box: ${HOST_NO_COMMANDS_MISSING}`);
      expect(onHost.opened).toEqual([]);
      expect(inServer.opened).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
