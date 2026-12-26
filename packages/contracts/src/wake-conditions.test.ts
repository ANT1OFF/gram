import { describe, expect, it } from "@effect/vitest";
import { HostDigestWake } from "./rpc/host-input.ts";
import * as Schema from "effect/Schema";
import {
  isNpmPackageName,
  WakeCondition,
  WakeConditionInput,
  wakeConditionLabel,
  wakeConditionWhen,
} from "./wake-conditions.ts";

const decode = Schema.decodeUnknownSync(WakeCondition);

describe("wake condition words", () => {
  it("decodes neither a metric it doesn't know nor a metric's fields under the other", () => {
    expect(() => decode({ kind: "machine", metric: "memory", below: 1 })).toThrow();
    expect(() => decode({ kind: "machine", metric: "diskFree", below: 20 })).toThrow();
    expect(() =>
      decode({ kind: "machine", metric: "load", below: Number.POSITIVE_INFINITY }),
    ).toThrow();
  });

  it("requires the fields for process, file and lock waits and never renders a marker", () => {
    for (const input of [
      { kind: "processExited", pid: 0 },
      { kind: "processExited", pid: 1.2 },
      { kind: "fileExists" },
      { kind: "fileContains", path: "build" },
      { kind: "lockReleased", name: "" },
    ])
      expect(() => decode(input)).toThrow();
    for (const input of [
      { kind: "processExited", pid: 123 },
      { kind: "fileExists", path: "done" },
      { kind: "fileContains", path: "build", marker: "PRIVATE_MARKER" },
      { kind: "lockReleased", name: "compile" },
    ]) {
      const value = decode(input);
      expect(wakeConditionWhen(value)).not.toContain("PRIVATE_MARKER");
      expect(wakeConditionLabel(value)).not.toContain("PRIVATE_MARKER");
    }
  });

  it("keeps older host digest cards readable without sending the marker", () => {
    const encode = Schema.encodeSync(HostDigestWake);
    const wake = { id: "one", at: 42, note: "read build" };
    expect(
      encode({ ...wake, condition: { kind: "fileContains", path: "build", marker: "marker" } }),
    ).toEqual(wake);
    const branch = { ...wake, condition: { kind: "branchMoved", repo: "acme/app" } as const };
    expect(encode(branch)).toEqual(branch);
  });

  it("refuses names and versions that could be read as flags", () => {
    expect(() =>
      decode({ kind: "releasePublished", source: "npm", name: "--registry=evil" }),
    ).toThrow();
    expect(() => decode({ kind: "releasePublished", source: "npm", name: "--registry" })).toThrow();
    expect(() => decode({ kind: "releasePublished", source: "github", name: "-x/y" })).toThrow();
    expect(() => decode({ kind: "versionChanged", target: "gh", from: "latest" })).toThrow();
    expect(() => decode({ kind: "versionChanged", target: "node" })).toThrow();
  });

  it("lists every kind and field of the union in schedule_wake's flat input, and no other", () => {
    const kinds = new Set(WakeCondition.members.map((member) => member.fields.kind.literal));
    expect(new Set(WakeConditionInput.fields.kind.literals)).toEqual(kinds);
    const fields = new Set(WakeCondition.members.flatMap((member) => Object.keys(member.fields)));
    expect(new Set(Object.keys(WakeConditionInput.fields))).toEqual(fields);
  });
});

describe("isNpmPackageName", () => {
  it("takes registry names and refuses every other spec npm would fetch", () => {
    for (const name of ["react", "@openai/codex", "@anthropic-ai/claude-code", "lodash.merge"])
      expect(isNpmPackageName(name)).toBe(true);
    for (const name of [
      "owner/repo",
      "github:owner/repo",
      "git+https://example.com/x.git",
      "https://example.com/x.tgz",
      "../x",
      "./x",
      "-x",
      "--registry=https://example.com",
      "React",
      "@scope/",
      "x@1.0.0",
    ])
      expect(isNpmPackageName(name)).toBe(false);
  });
});
