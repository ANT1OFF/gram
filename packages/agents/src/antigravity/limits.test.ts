import { describe, expect, it } from "vitest";
import {
  antigravitySubscriptionLimits,
  antigravityUsageEnv,
  isAntigravitySignedOut,
  isAntigravityUsageUnsupported,
  parseAntigravityUsageJson,
  parseAntigravityUsageText,
} from "./limits.ts";

const JSON_ENVELOPE = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t99%\t2026-12-20T20:11:03Z\n" +
    "Gemini Models\tFive Hour Limit Remaining\t99%\t2026-12-14T01:11:03Z\n" +
    "Claude and GPT models\tWeekly Limit Remaining\t100%\t\n" +
    "Claude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.75,
              reset_time: "2026-12-20T20:11:03Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.4,
              reset_time: "2026-12-14T01:11:03Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
};

describe("Antigravity subscription limit parsing", () => {
  it("maps Gemini Models 5h and weekly buckets from `agy usage --json` and ignores third-party pools", () => {
    expect(antigravitySubscriptionLimits(JSON.stringify(JSON_ENVELOPE))).toEqual([
      {
        status: "allowed",
        window: "seven_day",
        utilization: 0.25,
        resetsAt: Date.parse("2026-12-20T20:11:03Z"),
      },
      {
        status: "allowed",
        window: "five_hour",
        utilization: 0.6,
        resetsAt: Date.parse("2026-12-14T01:11:03Z"),
      },
    ]);
  });

  it("handles empty, absent, or Unix-epoch reset times and exhausted or disabled buckets", () => {
    expect(
      parseAntigravityUsageJson({
        status: "SUCCESS",
        num_turns: 0,
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-5h",
                    window: "5h",
                    remaining_fraction: 0,
                    reset_time: "",
                  },
                  {
                    id: "gemini-weekly",
                    window: "weekly",
                    remaining_fraction: 1,
                    reset_time: "1970-01-01T00:00:00Z",
                  },
                  {
                    id: "gemini-disabled",
                    window: "5h",
                    remaining_fraction: 0.5,
                    disabled: true,
                  },
                  {
                    id: "gemini-unknown-window",
                    window: "monthly",
                    remaining_fraction: 0.5,
                  },
                ],
              },
              {
                name: "Unknown Pool",
                buckets: [
                  {
                    id: "other-5h",
                    window: "5h",
                    remaining_fraction: 0.1,
                  },
                ],
              },
            ],
          },
        },
      }),
    ).toEqual([
      { status: "rejected", window: "five_hour", utilization: 1 },
      { status: "allowed", window: "seven_day", utilization: 0 },
    ]);
  });

  it("parses tab-separated `agy usage` rows, including empty reset times and unknown rows", () => {
    const tsv = [
      "Gemini Models\tWeekly Limit Remaining\t88%\t2026-12-20T20:11:03Z",
      "Gemini Models\tFive Hour Limit Remaining\t100%\t",
      "Gemini Models\tMystery Window\t50%\t2026-12-14T01:11:03Z",
      "Claude and GPT models\tWeekly Limit Remaining\t12%\t2026-12-20T20:11:03Z",
      "Claude and GPT models\tFive Hour Limit Remaining\t0%\t",
      "Unknown Pool\tFive Hour Limit Remaining\t25%\t2026-12-14T01:11:03Z",
      "Not a tab separated row",
      "Gemini Models\tFive Hour Limit Remaining\tnot-a-percent\t",
    ].join("\n");

    expect(parseAntigravityUsageText(tsv)).toEqual([
      {
        status: "allowed",
        window: "seven_day",
        utilization: 0.12,
        resetsAt: Date.parse("2026-12-20T20:11:03Z"),
      },
      {
        status: "allowed",
        window: "five_hour",
        utilization: 0,
      },
    ]);
  });

  it("falls back to TSV response when JSON lacks structured groups, and rejects failed or billed envelopes", () => {
    expect(
      parseAntigravityUsageJson({
        status: "SUCCESS",
        num_turns: 0,
        response:
          "Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-14T01:11:03Z\n" +
          "Claude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
      }),
    ).toEqual([
      {
        status: "rejected",
        window: "five_hour",
        utilization: 1,
        resetsAt: Date.parse("2026-12-14T01:11:03Z"),
      },
    ]);

    expect(parseAntigravityUsageJson({ ...JSON_ENVELOPE, status: "ERROR" })).toEqual([]);
    expect(parseAntigravityUsageJson({ ...JSON_ENVELOPE, num_turns: 1 })).toEqual([]);
    expect(antigravitySubscriptionLimits("{not-json")).toEqual([]);
    expect(antigravitySubscriptionLimits("")).toEqual([]);
  });

  it("strips inherited config overrides and disables auto-update in the usage env", () => {
    expect(
      antigravityUsageEnv({
        HOME: "/users/example",
        PATH: "/usr/bin",
        ANTIGRAVITY_CONFIG_REL_DIR: ".custom",
        ANTIGRAVITY_PERM_GRANTS: "all",
        ANTIGRAVITY_PLUGIN_SHIM_DIR: "/shims",
        EMPTY: undefined,
      }),
    ).toEqual({
      HOME: "/users/example",
      PATH: "/usr/bin",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
  });

  it("classifies signed-out and unsupported-subcommand CLI failures", () => {
    expect(
      isAntigravitySignedOut(
        "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.",
      ),
    ).toBe(true);
    expect(isAntigravitySignedOut("network timeout")).toBe(false);
    expect(isAntigravityUsageUnsupported('unexpected argument "usage"')).toBe(true);
    expect(isAntigravityUsageUnsupported("unknown command usage")).toBe(true);
    expect(isAntigravityUsageUnsupported("network timeout")).toBe(false);
  });
});
