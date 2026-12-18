import { describe, expect, it } from "vitest";
import {
  antigravitySubscriptionLimits,
  antigravityUsageEnv,
  isAntigravitySignedOut,
  isAntigravityUsageUnsupported,
  parseAntigravityUsageJson,
  parseAntigravityUsageOutput,
  parseAntigravityUsageText,
  parseAntigravityVersion,
  supportsAntigravityUsage,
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
  it("keeps independent 3p and Gemini windows in live reads", () => {
    for (const output of [JSON.stringify(JSON_ENVELOPE), JSON_ENVELOPE.response]) {
      const result = parseAntigravityUsageOutput(output, true);
      expect(result.ok && result.reports.map((r) => [r.quota, r.window])).toEqual([
        ["gemini", "seven_day"],
        ["gemini", "five_hour"],
        ["3p", "seven_day"],
        ["3p", "five_hour"],
      ]);
    }
    const depleted = parseAntigravityUsageOutput(
      JSON_ENVELOPE.response.replace(
        "Claude and GPT models\tFive Hour Limit Remaining\t100%\t",
        "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-14T05:30:00Z",
      ),
      true,
    );
    expect(
      depleted.ok && depleted.reports.filter((row) => row.status === "rejected"),
    ).toMatchObject([
      { quota: "3p", window: "five_hour", resetsAt: Date.parse("2026-12-14T05:30:00Z") },
    ]);
  });
  it("maps Gemini Models 5h and weekly buckets as model-scoped gemini quota and ignores third-party pools", () => {
    expect(antigravitySubscriptionLimits(JSON.stringify(JSON_ENVELOPE))).toEqual([
      {
        status: "allowed",
        window: "seven_day",
        quota: "gemini",
        scope: "models",
        utilization: 0.25,
        resetsAt: Date.parse("2026-12-20T20:11:03Z"),
      },
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: 0.6,
        resetsAt: Date.parse("2026-12-14T01:11:03Z"),
      },
    ]);
  });

  it("ignores a lookalike Gemini-prefixed pool placed ahead of Gemini Models in both JSON and TSV", () => {
    expect(
      parseAntigravityUsageJson({
        status: "SUCCESS",
        num_turns: 0,
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Business",
                buckets: [
                  {
                    id: "gemini-business-5h",
                    window: "5h",
                    remaining_fraction: 0.05,
                  },
                ],
              },
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-5h",
                    window: "5h",
                    remaining_fraction: 0.7,
                  },
                ],
              },
            ],
          },
        },
      }),
    ).toEqual([
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: expect.closeTo(0.3, 10),
      },
    ]);

    const tsv = [
      "Gemini Business\tFive Hour Limit Remaining\t5%\t",
      "Gemini Models\tFive Hour Limit Remaining\t70%\t",
    ].join("\n");
    expect(parseAntigravityUsageText(tsv)).toEqual([
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: expect.closeTo(0.3, 10),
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
      { status: "rejected", window: "five_hour", quota: "gemini", scope: "models", utilization: 1 },
      { status: "allowed", window: "seven_day", quota: "gemini", scope: "models", utilization: 0 },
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
        quota: "gemini",
        scope: "models",
        utilization: 0.12,
        resetsAt: Date.parse("2026-12-20T20:11:03Z"),
      },
      {
        status: "allowed",
        window: "five_hour",
        quota: "gemini",
        scope: "models",
        utilization: 0,
      },
    ]);
  });

  it("distinguishes authoritative empty snapshots from invalid, signed-out, and billed-turn output", () => {
    expect(
      parseAntigravityUsageOutput(
        JSON.stringify({
          status: "SUCCESS",
          num_turns: 0,
          command: { name: "usage", data: { groups: [] } },
        }),
      ),
    ).toEqual({ ok: true, reports: [] });

    expect(
      parseAntigravityUsageOutput("Claude and GPT models\tFive Hour Limit Remaining\t100%\t\n"),
    ).toEqual({ ok: true, reports: [] });

    // Malformed known Gemini bucket/row or arbitrary TSV must fail as invalid, never return ok: [].
    expect(
      parseAntigravityUsageOutput(
        JSON.stringify({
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
                      remaining_fraction: "0.5",
                    },
                  ],
                },
              ],
            },
          },
        }),
      ),
    ).toMatchObject({ ok: false, reason: "invalid" });

    expect(parseAntigravityUsageOutput("foo\tbar\t50%\n")).toMatchObject({
      ok: false,
      reason: "invalid",
    });

    expect(
      parseAntigravityUsageOutput("Gemini Models\tFive Hour Limit Remaining\tnot-a-percent\t\n"),
    ).toMatchObject({ ok: false, reason: "invalid" });

    expect(
      parseAntigravityUsageOutput(
        JSON.stringify({
          status: "SUCCESS",
          num_turns: 0,
          response:
            "Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-14T01:11:03Z\n" +
            "Claude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
        }),
      ),
    ).toEqual({
      ok: true,
      reports: [
        {
          status: "rejected",
          window: "five_hour",
          quota: "gemini",
          scope: "models",
          utilization: 1,
          resetsAt: Date.parse("2026-12-14T01:11:03Z"),
        },
      ],
    });

    expect(parseAntigravityUsageOutput("{truncated-json")).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(parseAntigravityUsageOutput("")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseAntigravityUsageOutput("random diagnostic prose")).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(
      parseAntigravityUsageOutput(JSON.stringify({ ...JSON_ENVELOPE, status: "ERROR" })),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(
      parseAntigravityUsageOutput(
        JSON.stringify({
          status: "ERROR",
          error: "Please sign in to view account usage.",
        }),
      ),
    ).toMatchObject({ ok: false, reason: "signed-out" });
    expect(
      parseAntigravityUsageOutput(JSON.stringify({ ...JSON_ENVELOPE, num_turns: 1 })),
    ).toMatchObject({ ok: false, reason: "billed-turn" });
  });

  it("builds a minimal allowlisted env that drops secrets, arbitrary LC_* names, and authenticated proxies, and canonicalizes Windows Path", () => {
    expect(
      antigravityUsageEnv(
        {
          HOME: "/users/example",
          PATH: "/usr/bin",
          LANG: "en_US.UTF-8",
          LC_ALL: "en_US.UTF-8",
          LC_TIME: "C",
          LC_API_TOKEN: "synthetic-lc-secret",
          HTTPS_PROXY: "http://proxy.internal:8080",
          HTTP_PROXY: "http://user:pass@proxy.internal:8080",
          all_proxy: "socks5://token@proxy.internal:1080",
          SSL_CERT_FILE: "/etc/ssl/certs/ca.pem",
          GEMINI_API_KEY: "synthetic-gemini-secret",
          GOOGLE_API_KEY: "synthetic-google-secret",
          ANTHROPIC_API_KEY: "synthetic-anthropic-secret",
          OPENAI_API_KEY: "synthetic-openai-secret",
          GH_TOKEN: "synthetic-gh-secret",
          CUSTOM_GATEWAY_TOKEN: "synthetic-gateway-secret",
          ANTIGRAVITY_CONFIG_REL_DIR: ".custom",
          ANTIGRAVITY_PERM_GRANTS: "all",
          ANTIGRAVITY_PLUGIN_SHIM_DIR: "/shims",
          EMPTY: undefined,
        },
        "darwin",
      ),
    ).toEqual({
      HOME: "/users/example",
      PATH: "/usr/bin",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      LC_TIME: "C",
      HTTPS_PROXY: "http://proxy.internal:8080",
      SSL_CERT_FILE: "/etc/ssl/certs/ca.pem",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });

    // Windows preserves case-insensitive Path and OS vars while dropping secrets and auth proxies.
    expect(
      antigravityUsageEnv(
        {
          Path: "C:\\Tools;C:\\Windows\\System32",
          SystemRoot: "C:\\Windows",
          TEMP: "C:\\Temp",
          HTTPS_PROXY: "http://proxy.corp:8080",
          http_proxy: "http://alice:secret@proxy.corp:8080",
          LC_API_TOKEN: "synthetic-lc-secret",
          GEMINI_API_KEY: "synthetic-gemini-secret",
        },
        "win32",
      ),
    ).toEqual({
      PATH: "C:\\Tools;C:\\Windows\\System32",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      HTTPS_PROXY: "http://proxy.corp:8080",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    });
  });

  it("checks CLI version capability strictly against 1.5.22 and classifies signed-out/unsupported diagnostics", () => {
    expect(parseAntigravityVersion("1.5.30\n")).toEqual([1, 5, 30]);
    expect(parseAntigravityVersion("agy version 1.5.22 (build 123)")).toEqual([1, 5, 22]);
    expect(parseAntigravityVersion("unknown")).toBeUndefined();
    expect(parseAntigravityVersion("error: node 20.1.0 crashed")).toBeUndefined();
    expect(supportsAntigravityUsage("1.5.21")).toBe(false);
    expect(supportsAntigravityUsage("1.5.22-rc.1")).toBe(false);
    expect(supportsAntigravityUsage("1.4.99")).toBe(false);
    expect(supportsAntigravityUsage("error: node 20.1.0 crashed")).toBe(false);
    expect(supportsAntigravityUsage("1.5.22")).toBe(true);
    expect(supportsAntigravityUsage("1.5.23-rc.1")).toBe(true);
    expect(supportsAntigravityUsage("1.5.30")).toBe(true);
    expect(supportsAntigravityUsage("1.6.0")).toBe(true);
    expect(supportsAntigravityUsage("2.0.0")).toBe(true);
    expect(supportsAntigravityUsage("no version here")).toBe(false);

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

it("keeps both pools separate for subscription polling", () => {
  for (const input of [JSON.stringify(JSON_ENVELOPE), JSON_ENVELOPE.response]) {
    const result = parseAntigravityUsageOutput(input, true);
    expect(result.ok && result.reports.map((r) => [r.quota, r.window])).toEqual([
      ["gemini", "seven_day"],
      ["gemini", "five_hour"],
      ["3p", "seven_day"],
      ["3p", "five_hour"],
    ]);
  }
});

it("keeps fresh Gemini reports when a Claude/GPT fraction is missing or malformed", () => {
  const groups = JSON_ENVELOPE.command.data.groups;
  const result = parseAntigravityUsageOutput(
    JSON.stringify({
      ...JSON_ENVELOPE,
      command: {
        name: "usage",
        data: {
          groups: [
            groups[0],
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-5h", window: "5h", remaining_fraction: "n/a" },
                { id: "3p-weekly", window: "weekly" },
              ],
            },
          ],
        },
      },
    }),
    true,
  );
  expect(result).toEqual({
    ok: true,
    reports: antigravitySubscriptionLimits(JSON.stringify(JSON_ENVELOPE)),
  });
});
