import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import { describe, expect, it } from "vitest";
import { HOST_PROTOCOL_OLDEST, HOST_PROTOCOL_VERSION } from "../host-protocol.ts";
import { HOST_REQUIRED_CAPABILITIES, HostRpcs } from "./host.ts";
import { describeHostWire, type HostWire, hostWireBreaks, type WireBreak } from "./host-wire.ts";

/**
 * The compatibility rule for joined machines: between releases the host protocol only grows, so a
 * host or a control plane of any release this build still talks to keeps working with it. A joined
 * machine can be several releases behind (it updates when someone asks it to), and a deployment
 * that runs Gram's host pins a release of its own. `host-released/<release>.json` is the protocol as
 * each release spoke it, from 1.19.0, the first recorded, on; the first test fails on any change a
 * release of `HOST_PROTOCOL_OLDEST` or later can't live with. See docs/MACHINES.md, "Machines on
 * different releases".
 *
 * When it fails, change the protocol another way: add a call, an optional field or a feature a host
 * names in its hello, and leave what is there as it is. Where a released build is certain never to
 * meet the change (a value sent only to a peer that named a feature for it), list the break in
 * `ACCEPTED`, with that reason; it applies to each release that has the call. A change no released build can live with is a new
 * `HOST_PROTOCOL_VERSION`, decided on purpose.
 */

const RELEASED = join(import.meta.dirname, "host-released");
const ROOT_PACKAGE = join(import.meta.dirname, "../../../../package.json");

/**
 * Breaks of a released protocol taken on purpose, by release, each with why no build of that
 * release meets it.
 */
type Accepted = WireBreak & { readonly because: string };

/** The first release that speaks OpenCode: its protocol already takes it, so nothing breaks. */
const FIRST_WITH_OPENCODE = "1.26.0";
const OPENED_ELSEWHERE =
  "A host sends it only for an OpenCode session, and a control plane of that release never opens one.";
const GATED =
  "A control plane sends it only to a host that names agent-opencode (host/protocol.ts), which no host of that release does.";
const STRIPPED =
  "An OpenCode worker's agent is left out of a digest sent to a host that doesn't name agent-opencode (withoutOpenCodeAgents).";
const WORKERS = 'payload.input.notice(kind "orchestration").features[].workers[].agent';
/** OpenCode, the third agent kind: each place `AgentKind` grew, and why no released peer meets it. */
const OPENCODE_BREAKS: ReadonlyArray<
  readonly [call: string, at: string, because: string, since?: string]
> = [
  ...[
    "connectorsAuthenticate",
    "connectorsReconnect",
    "connectorsSetEnabled",
    "connectorsStatus",
  ].map(
    (call) =>
      [`host.sessions.${call}`, 'error(_tag "AgentUnavailable").agent', OPENED_ELSEWHERE] as const,
  ),
  ["host.sessions.open", "payload.agent", GATED],
  ["host.sessions.open", "payload.model.agent", GATED],
  ["host.sessions.open", 'error(_tag "AgentUnavailable").agent', OPENED_ELSEWHERE],
  ["host.sessions.reload", "payload.agent", GATED],
  // A digest names its workers' agents from 1.21.0 on.
  ["host.sessions.send", WORKERS, STRIPPED, "1.21.0"],
  [
    "host.sessions.setModel",
    "payload.model.agent",
    "An OpenCode model goes only to an OpenCode session, and none is opened on a host of that release.",
  ],
  ["host.sessions.steer", WORKERS, STRIPPED, "1.21.0"],
];

/**
 * Breaks of a released protocol taken on purpose, by release, each with why no build of that
 * release meets it.
 */
/**
 * Grok Build and Antigravity, the fourth and fifth agent kinds, at each place OpenCode's grew: no
 * release before 1.33.0 speaks them. A control plane opens a session, reloads config or names a worker of either
 * only to a host that names `agent-grok` or `agent-antigravity` (host/session-gates.ts,
 * `withoutAgents`), which no released host does.
 */
const GROK_BECAUSE =
  "A control plane sends Grok Build only to a host that names agent-grok, and Antigravity only to one that names agent-antigravity, which no host of that release does, and never opens a session of either there.";

/** Grok Build's and Antigravity's agent kinds. */
const GROK_KINDS = ["grok", "antigravity"];
/** The first release that speaks Grok Build and Antigravity: its protocol already takes them. */
const FIRST_WITH_GROK = "1.33.0";

/** Whether `released` predates Grok Build and Antigravity. */
const beforeGrok = (released: Released): boolean =>
  byRelease(released.release, FIRST_WITH_GROK) < 0;

/**
 * GitHub Copilot, the sixth agent kind, at each place Grok's grew, and its `monthly` limit window
 * in a digest's budget: no release before 1.56.0 speaks either. A control plane opens a Copilot
 * session, reloads its config or names a Copilot worker only on a host that names `agent-copilot`
 * (host/session-gates.ts), and leaves Copilot's limits out of a digest for any other host
 * (`withoutAgents`), so no released host meets them.
 */
const FIRST_WITH_COPILOT = "1.56.0";
const COPILOT_BECAUSE =
  "A control plane sends GitHub Copilot only to a host that names agent-copilot, which no host of that release does, and never opens a Copilot session there.";
const COPILOT_LIMITS_BECAUSE =
  "Only GitHub Copilot's limits are monthly, and a control plane leaves Copilot's limits out of a digest sent to a host that doesn't name agent-copilot (withoutAgents), which no host of that release does.";
const BUDGET_WINDOW = 'payload.input.notice(kind "orchestration").budget.limits[].window';

/** Whether `released` predates GitHub Copilot. */
const beforeCopilot = (released: Released): boolean =>
  byRelease(released.release, FIRST_WITH_COPILOT) < 0;

/** The agent kinds `released` doesn't know, as a break names them. */
const unknownKinds = (released: Released): ReadonlyArray<string> => [
  ...(byRelease(released.release, FIRST_WITH_OPENCODE) < 0 ? ["opencode"] : []),
  ...(beforeGrok(released) ? GROK_KINDS : []),
  ...(beforeCopilot(released) ? ["copilot"] : []),
];

/** Why no peer of a release meets `kinds`, with OpenCode's own reason for the call where it is one. */
const becauseOf = (kinds: ReadonlyArray<string>, openCode?: string): string =>
  [
    ...(kinds.includes("opencode") && openCode !== undefined ? [openCode] : []),
    ...(kinds.some((kind) => GROK_KINDS.includes(kind)) ? [GROK_BECAUSE] : []),
    ...(kinds.includes("copilot") ? [COPILOT_BECAUSE] : []),
  ].join(" ");

const takes = (kinds: ReadonlyArray<string>): string =>
  `it now also takes ${kinds.map((kind) => JSON.stringify(kind)).join(", ")}`;

/** Calls whose agent grew only by the kinds after OpenCode, as every release with them took it. */
const GROK_ONLY_BREAKS: ReadonlyArray<readonly [call: string, at: string]> = [
  ["host.sessions.accountScope", "payload.agent"],
  ["host.sessions.accountScope", 'error(_tag "AgentUnavailable").agent'],
];

/** `machineMoving` is the control plane's own word while a session waits for its machine. */
const MADE_BY_THE_CONTROL_PLANE =
  "No host sends it: the control plane makes it itself while a session waits for its machine to come back from a move (host/following-sessions.ts), so it never crosses the wire.";

/** The first release whose protocol already carries `machineMoving`. */
const FIRST_WITH_MACHINE_MOVING = "1.40.0";

const ACCEPTED = (released: Released): ReadonlyArray<Accepted> => [
  ...("host.sessions.events" in released.calls &&
  byRelease(released.release, FIRST_WITH_MACHINE_MOVING) < 0
    ? [
        {
          at: "host.sessions.events success.event",
          what: 'it gained a shape: type "machineMoving"',
          because: MADE_BY_THE_CONTROL_PLANE,
        },
      ]
    : []),
  ...(beforeCopilot(released)
    ? ["host.sessions.send", "host.sessions.steer"]
        .filter((call) => call in released.calls)
        .map((call) => ({
          at: `${call} ${BUDGET_WINDOW}`,
          what: 'it now also takes "monthly"',
          because: COPILOT_LIMITS_BECAUSE,
        }))
    : []),
  ...GROK_ONLY_BREAKS.flatMap(([call, at]) => {
    const kinds = unknownKinds(released).filter((kind) => kind !== "opencode");
    return kinds.length > 0 && call in released.calls
      ? [{ at: `${call} ${at}`, what: takes(kinds), because: becauseOf(kinds) }]
      : [];
  }),
  ...OPENCODE_BREAKS.filter(
    ([call, , , since]) =>
      unknownKinds(released).length > 0 &&
      call in released.calls &&
      (since === undefined || byRelease(released.release, since) >= 0),
  ).map(([call, at, because]) => {
    const kinds = unknownKinds(released);
    return { at: `${call} ${at}`, what: takes(kinds), because: becauseOf(kinds, because) };
  }),
];

interface Released extends HostWire {
  /** The Gram release whose protocol this is. */
  readonly release: string;
}

/** `[major, minor, patch]`. */
const parts = (release: string): Array<number> => release.split(".").map(Number);
const byRelease = (a: string, b: string) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
};

const current = (): HostWire =>
  describeHostWire(HostRpcs, {
    protocol: HOST_PROTOCOL_VERSION,
    requires: HOST_REQUIRED_CAPABILITIES,
  });

const version = (): string =>
  (JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")) as { version: string }).version;

/** One call a line, so a release's change to the file shows which calls grew. */
const written = (release: string, wire: HostWire): string =>
  [
    "{",
    `"release": ${JSON.stringify(release)},`,
    `"protocol": ${wire.protocol},`,
    `"requires": ${JSON.stringify(wire.requires)},`,
    `"calls": {`,
    Object.entries(wire.calls)
      .map(([tag, call]) => `${JSON.stringify(tag)}: ${JSON.stringify(call)}`)
      .join(",\n"),
    "}",
    "}",
    "",
  ].join("\n");

/** Every recorded release's protocol, oldest first. */
const releases = (): Array<Released> =>
  readdirSync(RELEASED)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(RELEASED, name), "utf8")) as Released)
    .toSorted((a, b) => byRelease(a.release, b.release));

/** The releases this build's control plane still talks to, which it must keep working with. */
const spoken = () => releases().filter((each) => each.protocol >= HOST_PROTOCOL_OLDEST);

const told = (breaks: ReadonlyArray<WireBreak>) => breaks.map((b) => `${b.at}: ${b.what}`);

// `bun run host-protocol:release`, on a release's own pull request: this build's protocol is
// recorded as that release's, beside the earlier ones, which stay as they are.
if (process.env["GRAM_HOST_RELEASED"] === "write") {
  for (const each of spoken()) {
    const breaks = hostWireBreaks(each, current());
    if (breaks.length > ACCEPTED(each).length)
      throw new Error(`The protocol breaks ${each.release}'s; fix that before recording it.`);
  }
  const file = join(RELEASED, `${version()}.json`);
  if (!existsSync(file)) writeFileSync(file, written(version(), current()));
}

describe("the host protocol as released", () => {
  it.each(spoken().map((each) => [each.release, each] as const))(
    "is still spoken to %s: nothing its host or control plane relies on changed",
    (_release, each) => {
      const breaks = told(hostWireBreaks(each, current()));
      const accepted = told(ACCEPTED(each));
      expect(breaks.filter((b) => !accepted.includes(b))).toEqual([]);
      // An accepted break that is no longer one is taken off the list.
      expect(accepted.filter((b) => !breaks.includes(b))).toEqual([]);
    },
  );

  it("is recorded for every release from the first, ending at this tree's or the one before", () => {
    // `bun run host-protocol:release` on a release's pull request records what that release
    // speaks. This holds the newest to at most one release behind, so a call or field a release
    // added is soon held too, and leaves no minor release out between the first and the newest.
    const recorded = releases();
    expect(recorded[0]?.release).toBe("1.19.0");
    for (const each of recorded) expect(each.release).toMatch(/^\d+\.\d+\.\d+$/);
    for (let i = 1; i < recorded.length; i++) {
      const [wasMajor, wasMinor] = parts(recorded[i - 1]!.release);
      const [major, minor] = parts(recorded[i]!.release);
      const next = major === wasMajor ? minor! - wasMinor! : minor === 0 ? 1 : NaN;
      expect(next, `${recorded[i - 1]!.release} to ${recorded[i]!.release}`).toBeLessThanOrEqual(1);
      expect(next).toBeGreaterThanOrEqual(0);
    }
    const [major, minor] = parts(version());
    const [wasMajor, wasMinor] = parts(recorded.at(-1)!.release);
    expect(wasMajor).toBe(major);
    expect(minor! - wasMinor!).toBeGreaterThanOrEqual(0);
    expect(minor! - wasMinor!).toBeLessThanOrEqual(1);
  });

  it("keeps each release's file named after the release it records", () => {
    for (const name of readdirSync(RELEASED)) {
      const each = JSON.parse(readFileSync(join(RELEASED, name), "utf8")) as Released;
      expect(name).toBe(`${each.release}.json`);
    }
  });

  it("still talks to the newest recorded release", () => {
    expect(releases().at(-1)!.protocol).toBeGreaterThanOrEqual(HOST_PROTOCOL_OLDEST);
    expect(HOST_PROTOCOL_OLDEST).toBeLessThanOrEqual(HOST_PROTOCOL_VERSION);
  });
});

const wire = (...rpcs: ReadonlyArray<Rpc.AnyWithProps>): HostWire =>
  describeHostWire(RpcGroup.make(...rpcs), { protocol: 2, requires: ["files"] });

describe("what breaks a released peer", () => {
  const Kind = Schema.Literals(["a", "b"]);
  const base = {
    payload: { path: Schema.String, limit: Schema.optionalKey(Schema.Int) },
    success: Schema.Struct({ kind: Kind, size: Schema.Int }),
  };
  const was = wire(Rpc.make("list", base), Rpc.make("watch", { success: Kind, stream: true }));
  const against = (...rpcs: ReadonlyArray<Rpc.AnyWithProps>) =>
    told(hostWireBreaks(was, wire(...rpcs)));
  const watch = Rpc.make("watch", { success: Kind, stream: true });

  it("lets a protocol grow: a new call, a new optional field either way", () => {
    expect(
      against(
        Rpc.make("list", {
          payload: { ...base.payload, hidden: Schema.optionalKey(Schema.Boolean) },
          success: Schema.Struct({ ...base.success.fields, note: Schema.optionalKey(Kind) }),
        }),
        watch,
        Rpc.make("more", { payload: { id: Schema.String }, success: Schema.String }),
      ),
    ).toEqual([]);
  });

  it("names a removed call and one that changed how it answers", () => {
    expect(against(Rpc.make("watch", { success: Kind }))).toEqual([
      "list: the call was removed",
      "watch: it no longer answers with a stream",
    ]);
  });

  it("names a field that was removed, became required, or is new and required", () => {
    expect(
      against(
        Rpc.make("list", {
          payload: { path: Schema.String, limit: Schema.Int, depth: Schema.Int },
          success: Schema.Struct({ kind: Kind }),
        }),
        watch,
      ),
    ).toEqual([
      "list payload.limit: the field could be left out and is now required",
      "list payload.depth: a new field is required",
      "list success.size: the field was removed",
    ]);
    expect(
      against(
        Rpc.make("list", {
          payload: { path: Schema.optionalKey(Schema.String), limit: base.payload.limit },
          success: base.success,
        }),
        watch,
      ),
    ).toEqual(["list payload.path: the field was always sent and may now be left out"]);
  });

  it("names a value that changed its type, its bounds or the values it takes", () => {
    expect(
      against(
        Rpc.make("list", {
          payload: {
            path: Schema.String.check(Schema.isMaxLength(8)),
            limit: Schema.optionalKey(Schema.String),
          },
          success: Schema.Struct({ kind: Schema.Literals(["a", "c"]), size: Schema.Int }),
        }),
        watch,
      ),
    ).toEqual([
      "list payload.path: its maxLength changed from nothing to 8",
      'list payload.limit: its type changed from "integer" to "string"',
      'list success.kind: it no longer takes "b"',
      'list success.kind: it now also takes "c"',
    ]);
  });

  it("names a shape a choice gained or lost, and an error a call newly fails with", () => {
    const A = Schema.Struct({ kind: Schema.Literal("a") });
    const B = Schema.Struct({ kind: Schema.Literal("b"), at: Schema.Int });
    const C = Schema.Struct({ kind: Schema.Literal("c") });
    class Failed extends Schema.TaggedError<Failed>()("Failed", { message: Schema.String }) {}
    const before = wire(Rpc.make("next", { success: Schema.Union([A, B]) }));
    expect(
      told(
        hostWireBreaks(
          before,
          wire(Rpc.make("next", { success: Schema.Union([B, C]), error: Failed })),
        ),
      ),
    ).toEqual([
      'next success: one of its shapes was removed: kind "a"',
      'next success: it gained a shape: kind "c"',
      'next error: it gained a shape: _tag "Failed"',
    ]);
  });

  it("names a capability a host must newly serve, and a version that moved", () => {
    expect(
      told(hostWireBreaks(was, { ...was, protocol: 3, requires: ["files", "sessions"] })),
    ).toEqual([
      "protocol: the version went from 2 to 3",
      'requires: a host must now serve "sessions"',
    ]);
  });
});
