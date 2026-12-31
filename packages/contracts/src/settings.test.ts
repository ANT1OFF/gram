import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  PERSONAL_SETTINGS,
  isPersonalSetting,
  personalSettingKey,
  splitSettingsPatch,
  withoutPersonalSettings,
  customModelsOf,
  DEFAULT_SETTINGS,
  browserUseAllowed,
  GridLayout,
  Palette,
  Settings,
  SettingsPatch,
  TRANSCRIPT_TEXT_SIZE,
  transcriptTextSizeOf,
  transcriptWidthOf,
  applySettingsPatch,
  continueAfterRestart,
  overviewHiddenOf,
  overviewSectionsValue,
  overviewSidebarOf,
  helperDailyBudgetUsd,
  helperHourlyCalls,
  helperOn,
  helperSource,
  helperLocalFallback,
  helperLocalContextAllowed,
  notifyAboutOf,
  openAtLaunchOf,
  orchestratorConnectors,
  orchestratorPeerMessaging,
  orchestrationMode,
  sendKeyOf,
  restartOnMcpChangeOn,
  reviewRequestHolds,
  reviewRequestsAwaitBot,
  reviewRequestsAwaitChecks,
  reviewRequestsHideBots,
  reviewRequestsMaxAgeDays,
  trimsOldOutputs,
  worktreeSweepOf,
  usageHistoryEnabled,
} from "./settings.ts";
import { embeddingOn, withHostingMirror } from "./hosting-settings.ts";
import { docsArchiveOf } from "./docs-settings.ts";
import {
  dictationCleanupOf,
  dictationSoundVolumeOf,
  keepMicrophoneReadyOf,
  speechModelOf,
  speechModeOf,
  speechPerformanceOf,
  voiceInputOn,
} from "./voice-settings.ts";
import { reviewRequestReady } from "./review-requests.ts";
import { expectRoundTrip } from "./test-utils.ts";
import { connectorEntryProblem } from "./workspaces.ts";

describe("local usage history preferences", () => {
  it("preserves existing history by default and revokes only the selected provider", () => {
    const fresh = Schema.decodeUnknownSync(Settings)(DEFAULT_SETTINGS);
    expect(fresh.usageHistory).toBeUndefined();
    expect(usageHistoryEnabled(fresh, "claude")).toBe(true);
    expect(usageHistoryEnabled(fresh, "codex")).toBe(true);
    const patch = Schema.decodeUnknownSync(SettingsPatch)({ usageHistory: { claude: false } });
    const disabled = applySettingsPatch(fresh, patch);
    expect(usageHistoryEnabled(disabled, "claude")).toBe(false);
    expect(usageHistoryEnabled(disabled, "codex")).toBe(true);
    const both = applySettingsPatch(disabled, { usageHistory: { codex: false } });
    expect(both.usageHistory).toEqual({ claude: false, codex: false });
    const enabled = applySettingsPatch(both, { usageHistory: { claude: true } });
    expect(enabled.usageHistory).toEqual({ claude: true, codex: false });
    expect(enabled.helpers).toEqual(fresh.helpers);
    expectRoundTrip(Settings, enabled);
  });
});

const workPatch = (work: unknown) => Schema.decodeUnknownSync(SettingsPatch)({ work });

describe("what people decided about finished work", () => {
  it("changes one pull request and one workspace, leaving what another window saved", () => {
    const first = applySettingsPatch(
      DEFAULT_SETTINGS,
      workPatch({ looksGood: { key: "x/y#1 a", good: true }, ship: { one: { after: "Deploy." } } }),
    );
    const second = applySettingsPatch(
      first,
      workPatch({
        looksGood: { key: "x/y#2 a", good: true },
        ship: { two: { strategy: "squash" } },
      }),
    );
    expect(second.work).toEqual({
      looksGood: ["x/y#1 a", "x/y#2 a"],
      ship: { one: { after: "Deploy." }, two: { strategy: "squash" } },
    });
    const back = applySettingsPatch(
      second,
      workPatch({ looksGood: { key: "x/y#1 a", good: false } }),
    );
    expect(back.work).toEqual({ ...second.work, looksGood: ["x/y#2 a"] });
    expectRoundTrip(Settings, back);
  });
});

describe("Settings", () => {
  it("only lets each browser consent grant that agent's browser", () => {
    const settings = { agents: { ...DEFAULT_SETTINGS.agents, codexComputerUse: true } };
    expect(browserUseAllowed(settings, "codex")).toBe(true);
    for (const agent of ["claude", "antigravity", "grok", "opencode"] as const)
      expect(browserUseAllowed(settings, agent)).toBe(false);
  });

  it("defaults round-trip", () => {
    expectRoundTrip(Settings, DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.appearance).toEqual({
      look: "glass",
      paletteId: "neutral-dark",
      mode: "dark",
      density: "comfortable",
      contrast: "standard",
      motion: "system",
    });
  });

  it("has seen no workspace guide until a patch says so, keeping the other onboarding fields", () => {
    expect(DEFAULT_SETTINGS.onboarding.workspaceGuideSeen).toBeUndefined();
    const seen = applySettingsPatch(
      DEFAULT_SETTINGS,
      Schema.decodeUnknownSync(SettingsPatch)({ onboarding: { workspaceGuideSeen: true } }),
    );
    expect(seen.onboarding).toEqual({ welcomeSeen: false, workspaceGuideSeen: true });
    expectRoundTrip(Settings, seen);
  });

  it("rejects an unknown look", () => {
    expect(() =>
      Schema.decodeUnknownSync(Settings)({
        ...DEFAULT_SETTINGS,
        appearance: { ...DEFAULT_SETTINGS.appearance, look: "neon" },
      }),
    ).toThrow();
  });
});

const withNotifications = (notifications: Record<string, unknown>) =>
  Schema.decodeUnknownSync(Settings)({
    ...DEFAULT_SETTINGS,
    notifications: { ...DEFAULT_SETTINGS.notifications, ...notifications },
  });

describe("review request filters", () => {
  it("hides bots unless the setting says otherwise", () => {
    expect(reviewRequestsHideBots(DEFAULT_SETTINGS)).toBe(true);
    expect(reviewRequestsHideBots(withNotifications({ reviewRequestsHideBots: true }))).toBe(true);
    expect(reviewRequestsHideBots(withNotifications({ reviewRequestsHideBots: false }))).toBe(
      false,
    );
  });

  it("has no age cutoff until one is stored, and only a positive whole number is one", () => {
    expect(reviewRequestsMaxAgeDays(DEFAULT_SETTINGS)).toBeUndefined();
    expect(reviewRequestsMaxAgeDays(withNotifications({ reviewRequestsMaxAgeDays: 30 }))).toBe(30);
    for (const days of [0, -7, 1.5]) {
      expect(() => withNotifications({ reviewRequestsMaxAgeDays: days })).toThrow();
    }
  });

  it("holds no notification until a hold is turned on, and says when a PR is ready", () => {
    expect(reviewRequestsAwaitChecks(DEFAULT_SETTINGS)).toBe(false);
    expect(reviewRequestsAwaitBot(DEFAULT_SETTINGS)).toBe(false);
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      notifications: { reviewRequestsAwaitChecks: true, reviewRequestsAwaitBot: true },
    });
    const held = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(reviewRequestsAwaitChecks(held)).toBe(true);
    expect(reviewRequestsAwaitBot(held)).toBe(true);

    const none = { checks: false, bot: false };
    expect(reviewRequestReady({}, none)).toBe(true);
    expect(reviewRequestReady({ checks: "failing" }, none)).toBe(true);
    const checks = { checks: true, bot: false };
    expect(reviewRequestReady({}, checks)).toBe(false);
    expect(reviewRequestReady({ checks: "pending" }, checks)).toBe(false);
    expect(reviewRequestReady({ checks: "failing" }, checks)).toBe(false);
    expect(reviewRequestReady({ checks: "passing" }, checks)).toBe(true);
    expect(reviewRequestReady({ checks: "none" }, checks)).toBe(true);
    const bot = { checks: false, bot: true };
    expect(reviewRequestReady({ checks: "passing" }, bot)).toBe(false);
    expect(reviewRequestReady({ bot: { verdict: "approved", onHead: false } }, bot)).toBe(false);
    expect(reviewRequestReady({ bot: { verdict: "changesRequested", onHead: true } }, bot)).toBe(
      false,
    );
    expect(reviewRequestReady({ bot: { verdict: "approved", onHead: true } }, bot)).toBe(true);
    expect(reviewRequestReady({ bot: { verdict: "commented", onHead: true } }, bot)).toBe(true);
  });

  it("holds for the bot only in a repository listed as having one, in any case", () => {
    const awaiting = (reviewBotRepos?: ReadonlyArray<string>) =>
      withNotifications({
        reviewRequestsAwaitBot: true,
        ...(reviewBotRepos === undefined ? {} : { reviewBotRepos }),
      });
    expect(reviewRequestHolds(DEFAULT_SETTINGS, "example/api")).toEqual({
      checks: false,
      bot: false,
    });
    // Before the list is filled in, every repository holds, as the setting always did.
    expect(reviewRequestHolds(awaiting(), "example/api").bot).toBe(true);
    expect(reviewRequestHolds(awaiting(["EXAMPLE/api"]), "example/API").bot).toBe(true);
    expect(reviewRequestHolds(awaiting(["example/api"]), "example/web").bot).toBe(false);
    expect(reviewRequestHolds(awaiting([]), "example/api").bot).toBe(false);
    const listed = withNotifications({ reviewBotRepos: ["example/api"] });
    expect(reviewRequestHolds(listed, "example/api").bot).toBe(false);

    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      notifications: { reviewBotRepos: ["example/web"] },
    });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(awaiting(["example/api"]), patch);
    expectRoundTrip(Settings, next);
    expect(next.notifications.reviewBotRepos).toEqual(["example/web"]);
  });

  it("patches both in, and clears the cutoff with null", () => {
    const set = Schema.decodeUnknownSync(SettingsPatch)({
      notifications: { reviewRequestsHideBots: false, reviewRequestsMaxAgeDays: 7 },
    });
    const applied = applySettingsPatch(DEFAULT_SETTINGS, set);
    expect(applied.notifications.reviewRequestsHideBots).toBe(false);
    expect(reviewRequestsMaxAgeDays(applied)).toBe(7);

    const cleared = Schema.decodeUnknownSync(SettingsPatch)({
      notifications: { reviewRequestsMaxAgeDays: null },
    });
    const after = applySettingsPatch(applied, cleared);
    expect(reviewRequestsMaxAgeDays(after)).toBeUndefined();
    expect(after.notifications.reviewRequestsHideBots).toBe(false);
  });
});

describe("SettingsPatch", () => {
  it("still applies when the stored settings hold a value an older Gram wrote", () => {
    const stored = applySettingsPatch(DEFAULT_SETTINGS, {
      helpers: { source: "local" },
    } as unknown as SettingsPatch);
    const next = applySettingsPatch(stored, { onboarding: { lastSeenVersion: "1.0.0" } });
    expect(next.onboarding.lastSeenVersion).toBe("1.0.0");
  });

  it("decodes a partial group and merges it field by field", () => {
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      updates: { channel: "prerelease" },
      appearance: { look: "glass" },
      logLevel: "debug",
    });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(next.updates.channel).toBe("prerelease");
    expect(next.appearance).toEqual({ ...DEFAULT_SETTINGS.appearance, look: "glass" });
    expect(next.logLevel).toBe("debug");
    expect(next.sidebar).toBe(DEFAULT_SETTINGS.sidebar);
    expectRoundTrip(Settings, next);
  });

  it("accepts an empty patch and rejects invalid field values", () => {
    expect(applySettingsPatch(DEFAULT_SETTINGS, {})).toEqual(DEFAULT_SETTINGS);
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ appearance: { motion: "fast" } }),
    ).toThrow();
  });
});

const withMode = (defaultMode: Settings["agents"]["defaultMode"]): Settings => ({
  ...DEFAULT_SETTINGS,
  agents: { ...DEFAULT_SETTINGS.agents, defaultMode },
});

const withChoice = (value: boolean) =>
  applySettingsPatch(DEFAULT_SETTINGS, { workspaces: { continueAfterRestart: value } });

describe("workspaces.continueAfterRestart", () => {
  it("is off until turned on, and a patch turns it on and off again", () => {
    expect("workspaces" in DEFAULT_SETTINGS).toBe(false);
    expect(continueAfterRestart(DEFAULT_SETTINGS)).toBe(false);
    const on = applySettingsPatch(
      DEFAULT_SETTINGS,
      Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { continueAfterRestart: true } }),
    );
    expect(continueAfterRestart(on)).toBe(true);
    expectRoundTrip(Settings, on);
    const off = applySettingsPatch(on, { workspaces: { continueAfterRestart: false } });
    expect(continueAfterRestart(off)).toBe(false);
  });

  it("defaults off and preserves explicit choices through stored settings decoding", () => {
    expect(continueAfterRestart(DEFAULT_SETTINGS)).toBe(false);
    expect(continueAfterRestart(withChoice(false))).toBe(false);
    expect(continueAfterRestart(withChoice(true))).toBe(true);
    const saved = Schema.decodeUnknownSync(Settings)(withChoice(true));
    expect(continueAfterRestart(saved)).toBe(true);
    expect(
      continueAfterRestart(
        applySettingsPatch(saved, {
          workspaces: { continueAfterRestart: false },
        }),
      ),
    ).toBe(false);
  });
});

describe("workspaces.docsArchive", () => {
  it("archives on 7 and 14 days and keeps 2,000 unless told otherwise, refusing a keep out of range", () => {
    expect(docsArchiveOf(DEFAULT_SETTINGS)).toEqual({ prDays: 7, workerDays: 14, keep: 2000 });
    const tuned = applySettingsPatch(DEFAULT_SETTINGS, {
      workspaces: { docsArchivePrDays: 2, docsArchiveWorkerDays: 30, docsArchiveKeep: 500 },
    });
    expectRoundTrip(Settings, tuned);
    expect(docsArchiveOf(tuned)).toEqual({ prDays: 2, workerDays: 30, keep: 500 });
    for (const docsArchiveKeep of [0, 9, 5001])
      expect(() =>
        Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { docsArchiveKeep } }),
      ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { docsArchivePrDays: 0 } }),
    ).toThrow();
  });
});

describe("workspaces.trimOldOutputs", () => {
  it("is off until turned on", () => {
    expect(trimsOldOutputs(DEFAULT_SETTINGS)).toBe(false);
    const on = applySettingsPatch(DEFAULT_SETTINGS, { workspaces: { trimOldOutputs: true } });
    expectRoundTrip(Settings, on);
    expect(trimsOldOutputs(on)).toBe(true);
    const off = applySettingsPatch(on, { workspaces: { trimOldOutputs: false } });
    expect(trimsOldOutputs(off)).toBe(false);
  });
});

describe("workspaces.worktreeSweep", () => {
  it("is on until turned off, and runs on 3 and 14 days unless told otherwise", () => {
    expect(worktreeSweepOf(DEFAULT_SETTINGS)).toEqual({ freeAfterDays: 3, removeAfterDays: 14 });
    const on = applySettingsPatch(
      DEFAULT_SETTINGS,
      Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { worktreeSweep: true } }),
    );
    expect(worktreeSweepOf(on)).toEqual({ freeAfterDays: 3, removeAfterDays: 14 });
    const tuned = applySettingsPatch(on, {
      workspaces: { worktreeSweepFreeDays: 1, worktreeSweepRemoveDays: 30 },
    });
    expectRoundTrip(Settings, tuned);
    expect(worktreeSweepOf(tuned)).toEqual({ freeAfterDays: 1, removeAfterDays: 30 });
    // Decoding stored settings retains the choice and day counts without adding defaults.
    expect(Schema.decodeUnknownSync(Settings)(DEFAULT_SETTINGS).workspaces).toBeUndefined();
    expect(worktreeSweepOf(Schema.decodeUnknownSync(Settings)(DEFAULT_SETTINGS))).toEqual({
      freeAfterDays: 3,
      removeAfterDays: 14,
    });
    expect(worktreeSweepOf(Schema.decodeUnknownSync(Settings)(tuned))).toEqual({
      freeAfterDays: 1,
      removeAfterDays: 30,
    });
    // An explicit off stays off.
    const off = applySettingsPatch(tuned, { workspaces: { worktreeSweep: false } });
    expect(worktreeSweepOf(off)).toBeUndefined();
    expect(worktreeSweepOf(Schema.decodeUnknownSync(Settings)(off))).toBeUndefined();
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { worktreeSweepFreeDays: 0 } }),
    ).toThrow();
  });
});

describe("workspaces.orchestratorPeerMessaging", () => {
  it("is off until turned on", () => {
    expect(orchestratorPeerMessaging(DEFAULT_SETTINGS)).toBe(false);
    const on = applySettingsPatch(
      DEFAULT_SETTINGS,
      Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { orchestratorPeerMessaging: true } }),
    );
    expect(orchestratorPeerMessaging(on)).toBe(true);
    expectRoundTrip(Settings, on);
  });
});

describe("workspaces.orchestratorConnectors", () => {
  it("is none until listed, trims its entries, and keeps continueAfterRestart when patched", () => {
    expect(orchestratorConnectors(DEFAULT_SETTINGS)).toEqual([]);
    const on = applySettingsPatch(
      applySettingsPatch(DEFAULT_SETTINGS, { workspaces: { continueAfterRestart: true } }),
      Schema.decodeUnknownSync(SettingsPatch)({
        workspaces: { orchestratorConnectors: [" parse ", "https://mcp.example.invalid/teams"] },
      }),
    );
    expect(orchestratorConnectors(on)).toEqual(["parse", "https://mcp.example.invalid/teams"]);
    expect(continueAfterRestart(on)).toBe(true);
    expectRoundTrip(Settings, on);
  });

  it("refuses an address that carries more than the server's location", () => {
    for (const ok of [
      "parse",
      "claude.ai Teams",
      "https://mcp.example.invalid/teams",
      "https://*.organization.example.invalid/*",
    ]) {
      expect(connectorEntryProblem(ok), ok).toBeUndefined();
    }
    for (const bad of [
      "https://user:secret@organization.example.invalid/x",
      "https://organization.example.invalid/x?token=abc",
      "https://organization.example.invalid/x#k",
      " ",
    ]) {
      expect(connectorEntryProblem(bad), bad).toBeDefined();
      expect(() =>
        Schema.decodeUnknownSync(SettingsPatch)({ workspaces: { orchestratorConnectors: [bad] } }),
      ).toThrow();
    }
  });
});

describe("hosted features", () => {
  it("are off unless turned on, and turn off again", () => {
    expect(embeddingOn(DEFAULT_SETTINGS)).toBe(false);
    const patch = Schema.decodeUnknownSync(SettingsPatch)({ hosting: { enabled: true } });
    const on = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, on);
    expect(embeddingOn(on)).toBe(true);
    expect(embeddingOn(applySettingsPatch(on, { hosting: { enabled: false } }))).toBe(false);
  });

  it("can't be turned on by a patch under the name it had while it was experimental", () => {
    const old = Schema.decodeUnknownSync(SettingsPatch)({ experimental: { embedding: true } });
    expect(embeddingOn(applySettingsPatch(DEFAULT_SETTINGS, old))).toBe(false);
  });

  it("are read from a server on either side of the rename, the new name first", () => {
    // A server from before the rename answers only the old name; one after answers both.
    const older = Schema.decodeUnknownSync(Settings)({
      ...Schema.encodeSync(Settings)(DEFAULT_SETTINGS),
      experimental: { embedding: true },
    });
    expect(embeddingOn(older)).toBe(true);
    expect(embeddingOn({ hosting: { enabled: false }, experimental: { embedding: true } })).toBe(
      false,
    );
    const on = applySettingsPatch(DEFAULT_SETTINGS, { hosting: { enabled: true } });
    expect(withHostingMirror(on).experimental).toEqual({ embedding: true });
    expect(withHostingMirror(DEFAULT_SETTINGS).experimental).toEqual({ embedding: false });
    expectRoundTrip(Settings, withHostingMirror(on));
  });
});

describe("voice input", () => {
  it("is on unless turned off, and turns on again", () => {
    expect(voiceInputOn(DEFAULT_SETTINGS)).toBe(true);
    const off = applySettingsPatch(
      DEFAULT_SETTINGS,
      Schema.decodeUnknownSync(SettingsPatch)({ voice: { enabled: false } }),
    );
    expectRoundTrip(Settings, off);
    expect(voiceInputOn(off)).toBe(false);
    expect(voiceInputOn(applySettingsPatch(off, { voice: { enabled: null } }))).toBe(true);
    // The name it had while it was experimental now means nothing (migration 0019 moved it).
    const old = Schema.decodeUnknownSync(SettingsPatch)({ experimental: { voiceInput: false } });
    expect(voiceInputOn(applySettingsPatch(DEFAULT_SETTINGS, old))).toBe(true);
  });

  it("keeps the microphone closed unless asked, and runs the Balanced stop's model until the slider moves", () => {
    expect(keepMicrophoneReadyOf(DEFAULT_SETTINGS)).toBe(false);
    expect(dictationSoundVolumeOf(DEFAULT_SETTINGS)).toBe(0.5);
    const quiet = applySettingsPatch(DEFAULT_SETTINGS, { voice: { soundVolume: 0.2 } });
    expect(dictationSoundVolumeOf(quiet)).toBe(0.2);
    expect(dictationSoundVolumeOf(applySettingsPatch(quiet, { voice: { sounds: false } }))).toBe(0);
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ voice: { soundVolume: 1.5 } }),
    ).toThrow();
    const ready = applySettingsPatch(DEFAULT_SETTINGS, { voice: { keepMicrophoneReady: true } });
    expect(keepMicrophoneReadyOf(ready)).toBe(true);
    expect(
      keepMicrophoneReadyOf(applySettingsPatch(ready, { voice: { keepMicrophoneReady: null } })),
    ).toBe(false);
    const all = { fillers: true, formatting: true, symbols: true };
    expect(dictationCleanupOf(DEFAULT_SETTINGS)).toEqual(all);
    const plain = applySettingsPatch(DEFAULT_SETTINGS, {
      voice: { removeFillers: false, spokenFormatting: false, spokenSymbols: false },
    });
    expect(dictationCleanupOf(plain)).toEqual({
      fillers: false,
      formatting: false,
      symbols: false,
    });
    expect(
      dictationCleanupOf(applySettingsPatch(plain, { voice: { spokenSymbols: null } })).symbols,
    ).toBe(true);
    expect(speechPerformanceOf(DEFAULT_SETTINGS)).toBe("balanced");
    expect(speechModelOf(DEFAULT_SETTINGS)).toBe("nemotron-speech-en-0.6b-560ms-int8");
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      voice: { enabled: true, performance: "efficient" },
    });
    expectRoundTrip(SettingsPatch, patch);
    const on = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, on);
    expect(voiceInputOn(on)).toBe(true);
    expect(speechModelOf(on)).toBe("nemotron-speech-en-0.6b-1120ms-int8");
    const cleared = applySettingsPatch(on, { voice: { performance: null } });
    expect(speechModelOf(cleared)).toBe("nemotron-speech-en-0.6b-560ms-int8");
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ voice: { performance: "quality" } }),
    ).toThrow();
  });
});

describe("voice input mode", () => {
  it("is Accurate until the user picks Live, and refuses anything else", () => {
    expect(speechModeOf(DEFAULT_SETTINGS)).toBe("accurate");
    const patch = Schema.decodeUnknownSync(SettingsPatch)({ voice: { mode: "live" } });
    expectRoundTrip(SettingsPatch, patch);
    const live = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, live);
    expect(speechModeOf(live)).toBe("live");
    expect(speechPerformanceOf(live)).toBe("balanced");
    expect(speechModeOf(applySettingsPatch(live, { voice: { mode: null } }))).toBe("accurate");
    expect(() => Schema.decodeUnknownSync(SettingsPatch)({ voice: { mode: "fast" } })).toThrow();
  });
});

describe("orchestration mode", () => {
  it("runs unattended threads in auto unless the user bypasses permissions everywhere", () => {
    expect(orchestrationMode(withMode("default"))).toBe("auto");
    expect(orchestrationMode(withMode("acceptEdits"))).toBe("auto");
    expect(orchestrationMode(withMode("auto"))).toBe("auto");
    expect(orchestrationMode(withMode("bypassPermissions"))).toBe("bypassPermissions");
  });
});

describe("reading settings", () => {
  const decodePatch = Schema.decodeUnknownSync(SettingsPatch);

  it("reads the original 14px comfortable column while unset", () => {
    expect(transcriptTextSizeOf(DEFAULT_SETTINGS)).toBe(TRANSCRIPT_TEXT_SIZE.default);
    expect(transcriptWidthOf(DEFAULT_SETTINGS)).toBe("comfortable");
  });

  it("sets and clears the text size and width", () => {
    const set = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ reading: { textSize: 17, width: "wide" } }),
    );
    expect(transcriptTextSizeOf(set)).toBe(17);
    expect(transcriptWidthOf(set)).toBe("wide");
    expectRoundTrip(Settings, set);

    const cleared = applySettingsPatch(set, decodePatch({ reading: { textSize: null } }));
    expect(cleared.reading).toEqual({ width: "wide" });
  });

  it("refuses a size outside the range and an unknown width", () => {
    expect(() => decodePatch({ reading: { textSize: TRANSCRIPT_TEXT_SIZE.max + 1 } })).toThrow();
    expect(() => decodePatch({ reading: { textSize: TRANSCRIPT_TEXT_SIZE.min - 1 } })).toThrow();
    expect(() => decodePatch({ reading: { textSize: 15.5 } })).toThrow();
    expect(() => decodePatch({ reading: { width: "huge" } })).toThrow();
  });
});

describe("SettingsPatch clearing", () => {
  const decodePatch = Schema.decodeUnknownSync(SettingsPatch);
  const configured = applySettingsPatch(
    DEFAULT_SETTINGS,
    decodePatch({
      layout: { focusMode: true },
      fonts: { mono: "Geist Mono", monoSize: 13 },
      updates: { pinnedVersion: "1.8.0" },
    }),
  );

  it("sets, clears and leaves unchanged", () => {
    expect(configured.layout?.focusMode).toBe(true);
    expect(configured.fonts).toEqual({ mono: "Geist Mono", monoSize: 13 });

    const cleared = applySettingsPatch(
      configured,
      decodePatch({ layout: { focusMode: null }, fonts: { mono: null } }),
    );
    expect(cleared.layout).toEqual({});
    expect(cleared.fonts).toEqual({ monoSize: 13 });
    expect(cleared.updates).toEqual({ channel: "stable", pinnedVersion: "1.8.0" });
    expectRoundTrip(Settings, cleared);

    expect(applySettingsPatch(configured, decodePatch({ fonts: {}, layout: {} }))).toEqual(
      configured,
    );
    expect(applySettingsPatch(configured, {})).toEqual(configured);
  });

  it("rejects null for required fields and whole groups", () => {
    expect(() => decodePatch({ appearance: { look: null } })).toThrow();
    expect(() => decodePatch({ updates: { channel: null } })).toThrow();
    expect(() => decodePatch({ layout: null })).toThrow();
  });
});

describe("layout.grid", () => {
  const decodeGrid = Schema.decodeUnknownSync(GridLayout);

  it("rejects mismatched counts, non-positive fractions and an out-of-range focus", () => {
    const base = { preset: "2x2", panes: ["t1", "t2", null, null] };
    expect(() => decodeGrid(base)).not.toThrow();
    for (const bad of [
      { ...base, panes: ["t1", "t2", null] },
      { ...base, preset: "3c2r" },
      { ...base, colFr: [1, 1, 1] },
      { ...base, rowFr: [1] },
      { ...base, colFr: [1, 0] },
      { ...base, rowFr: [2, -1] },
      { ...base, focused: 4 },
      { ...base, preset: "4x4" },
    ])
      expect(() => decodeGrid(bad), JSON.stringify(bad)).toThrow();
  });

  it("patches in and clears with null, leaving the rest of the layout alone", () => {
    const decodePatch = Schema.decodeUnknownSync(SettingsPatch);
    const grid = { preset: "2c", panes: ["t1", "t2"], colFr: [2, 1], focused: 1 };
    const focused = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { focusMode: true } }),
    );
    const withGrid = applySettingsPatch(focused, decodePatch({ layout: { grid } }));
    expect(withGrid.layout).toEqual({ focusMode: true, grid });
    expectRoundTrip(Settings, withGrid);

    const cleared = applySettingsPatch(withGrid, decodePatch({ layout: { grid: null } }));
    expect(cleared.layout).toEqual({ focusMode: true });
    expect(() => decodePatch({ layout: { grid: { preset: "2c", panes: ["t1"] } } })).toThrow();
  });
});

describe("panel and focus mode", () => {
  const decodePatch = Schema.decodeUnknownSync(SettingsPatch);

  it("sets and clears Quiet when idle beside the other layout fields", () => {
    const on = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { focusMode: true, quietWhenIdle: true } }),
    );
    expect(on.layout).toEqual({ focusMode: true, quietWhenIdle: true });
    expectRoundTrip(Settings, on);
    const off = applySettingsPatch(on, decodePatch({ layout: { quietWhenIdle: null } }));
    expect(off.layout).toEqual({ focusMode: true });
  });

  it("reads the overview sidebar as automatic until it is set", () => {
    expect(overviewSidebarOf(DEFAULT_SETTINGS)).toBeUndefined();
    for (const mode of ["open", "compact", "hidden"] as const) {
      const set = applySettingsPatch(
        DEFAULT_SETTINGS,
        decodePatch({ layout: { overviewSidebar: mode } }),
      );
      expect(overviewSidebarOf(set)).toBe(mode);
      expectRoundTrip(Settings, set);
    }
    expect(() => decodePatch({ layout: { overviewSidebar: "wide" } })).toThrow();

    // Clearing it goes back to automatic.
    const picked = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { overviewSidebar: "open" } }),
    );
    const cleared = applySettingsPatch(picked, decodePatch({ layout: { overviewSidebar: null } }));
    expect(overviewSidebarOf(cleared)).toBeUndefined();
    expect(cleared.layout).toEqual({});
  });

  it("shows the overview's sections but usage by default, storing only what differs", () => {
    expect(overviewHiddenOf(DEFAULT_SETTINGS)).toEqual(["usage"]);
    expect(overviewSectionsValue(["usage"])).toBeNull();
    expect(overviewSectionsValue(["usage", "solo"])).toEqual({ solo: false });
    expect(overviewSectionsValue([])).toEqual({ usage: true });

    const off = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { overviewSections: overviewSectionsValue(["doneToday", "solo"]) } }),
    );
    expect(off.layout?.overviewSections).toEqual({
      solo: false,
      doneToday: false,
      usage: true,
    });
    // In the order they sit in the column, whatever order they were turned off in.
    expect(overviewHiddenOf(off)).toEqual(["solo", "doneToday"]);
    expectRoundTrip(Settings, off);

    // A section stored as shown reads as shown; a patch replaces the whole set.
    const shown = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { overviewSections: { pullRequests: true } } }),
    );
    expect(overviewHiddenOf(shown)).toEqual(["usage"]);
    const replaced = applySettingsPatch(
      off,
      decodePatch({ layout: { overviewSections: { usage: false } } }),
    );
    expect(overviewHiddenOf(replaced)).toEqual(["usage"]);
    expect(() => decodePatch({ layout: { overviewSections: { solo: "no" } } })).toThrow();

    const cleared = applySettingsPatch(off, decodePatch({ layout: { overviewSections: null } }));
    expect(overviewHiddenOf(cleared)).toEqual(["usage"]);
    expect(cleared.layout).toEqual({});
  });

  it("sets and clears what a launch opens, read as the last orchestrator while unset", () => {
    expect(openAtLaunchOf(DEFAULT_SETTINGS)).toBe("orchestrator");
    const thread = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ layout: { focusMode: true, openAtLaunch: "thread" } }),
    );
    expect(openAtLaunchOf(thread)).toBe("thread");
    expectRoundTrip(Settings, thread);
    const cleared = applySettingsPatch(thread, decodePatch({ layout: { openAtLaunch: null } }));
    expect(cleared.layout).toEqual({ focusMode: true });
    expect(() => decodePatch({ layout: { openAtLaunch: "board" } })).toThrow();
  });

  it("sets and clears what notifies, read as asks and failures while unset", () => {
    expect(notifyAboutOf(DEFAULT_SETTINGS)).toBe("asksAndFailures");
    const asks = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ notifications: { notifyAbout: "asks" } }),
    );
    expect(notifyAboutOf(asks)).toBe("asks");
    expectRoundTrip(Settings, asks);
    const cleared = applySettingsPatch(asks, decodePatch({ notifications: { notifyAbout: null } }));
    expect(cleared.notifications).toEqual(DEFAULT_SETTINGS.notifications);
    expect(() => decodePatch({ notifications: { notifyAbout: "everything" } })).toThrow();
  });

  it("patches panel fields, and sets and clears focus mode", () => {
    const next = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ panel: { open: false, width: 480, tab: "pr" }, layout: { focusMode: true } }),
    );
    expect(next.panel).toEqual({ side: "right", open: false, width: 480, tab: "pr" });
    expect(next.layout?.focusMode).toBe(true);
    expectRoundTrip(Settings, next);

    const cleared = applySettingsPatch(next, decodePatch({ layout: { focusMode: null } }));
    expect(cleared.layout).toEqual({});
    expect(cleared.panel).toEqual(next.panel);

    expect(decodePatch({ panel: { tab: "notifications" } })).toEqual({
      panel: { tab: "notifications" },
    });
    expect(() => decodePatch({ panel: { tab: "browser" } })).toThrow();
    expect(() => decodePatch({ panel: { open: null } })).toThrow();
  });
});

describe("agents.defaultFolder", () => {
  const decodePatch = Schema.decodeUnknownSync(SettingsPatch);

  it("is optional, patches in with ~, and clears with null", () => {
    expect(DEFAULT_SETTINGS.agents.defaultFolder).toBeUndefined();
    const stored = Schema.encodeSync(Settings)(DEFAULT_SETTINGS);
    expect(Schema.decodeUnknownSync(Settings)(stored)).toEqual(DEFAULT_SETTINGS);

    const next = applySettingsPatch(
      DEFAULT_SETTINGS,
      decodePatch({ agents: { defaultFolder: "~/Documents/code" } }),
    );
    expect(next.agents).toEqual({ ...DEFAULT_SETTINGS.agents, defaultFolder: "~/Documents/code" });
    expectRoundTrip(Settings, next);

    const cleared = applySettingsPatch(next, decodePatch({ agents: { defaultFolder: null } }));
    expect(cleared.agents).toEqual(DEFAULT_SETTINGS.agents);
  });
});

describe("agents.restartOnMcpChange", () => {
  it("is on while absent, patches off and back, and round-trips", () => {
    expect(DEFAULT_SETTINGS.agents.restartOnMcpChange).toBeUndefined();
    expect(restartOnMcpChangeOn(DEFAULT_SETTINGS)).toBe(true);
    const decodePatch = Schema.decodeUnknownSync(SettingsPatch);
    const patch = decodePatch({ agents: { restartOnMcpChange: false } });
    expectRoundTrip(SettingsPatch, patch);
    const off = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, off);
    expect(restartOnMcpChangeOn(off)).toBe(false);
    expect(off.agents.idleEvictMinutes).toBe(DEFAULT_SETTINGS.agents.idleEvictMinutes);
    const on = applySettingsPatch(off, decodePatch({ agents: { restartOnMcpChange: true } }));
    expect(restartOnMcpChangeOn(on)).toBe(true);
    expect(() => decodePatch({ agents: { restartOnMcpChange: "yes" } })).toThrow();
  });
});

describe("agents.workerModels", () => {
  it("is absent by default, patches in as a whole roster, and clears with null", () => {
    expect(DEFAULT_SETTINGS.agents.workerModels).toBeUndefined();
    const decodePatch = Schema.decodeUnknownSync(SettingsPatch);
    const roster = [
      { agent: "claude", model: "opus", useFor: "orchestration, implementation", default: true },
      { agent: "codex", model: "gpt-6.1-sol", profileId: "gw", useFor: "reviews, audits" },
    ];
    const patch = decodePatch({ agents: { workerModels: roster } });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, next);
    expect(next.agents.workerModels).toEqual(roster);
    const cleared = applySettingsPatch(next, decodePatch({ agents: { workerModels: null } }));
    expect(cleared.agents).toEqual(DEFAULT_SETTINGS.agents);
  });
});

describe("Palette", () => {
  it("round-trips a seeded preset with its light pairing", () => {
    const tokyoNight = Schema.decodeUnknownSync(Palette)({
      id: "tokyo-night",
      name: "Tokyo Night",
      mode: "dark",
      pairId: "tokyo-light",
      seeds: {
        bg: "#1a1b26",
        surface: "#16161e",
        text: "#c0caf5",
        muted: "#565f89",
        accent: "#7aa2f7",
        accent2: "#bb9af7",
        red: "#f7768e",
        green: "#9ece6a",
        yellow: "#e0af68",
        cyan: "#7dcfff",
      },
    });
    expectRoundTrip(Palette, tokyoNight);
    expect(() =>
      Schema.decodeUnknownSync(Palette)({
        ...tokyoNight,
        seeds: { ...tokyoNight.seeds, bg: "navy" },
      }),
    ).toThrow();
  });
});

describe("agents.customModels", () => {
  it("is absent by default, patches in as a whole list, and reads back per agent", () => {
    expect(customModelsOf(DEFAULT_SETTINGS, "claude")).toEqual([]);
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      agents: {
        customModels: [
          { agent: "claude", id: "opus[1m]", name: "Opus, 1M context" },
          { agent: "codex", id: "gpt-preview", effort: false },
        ],
      },
    });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, next);
    expect(next.agents.defaultMode).toBe(DEFAULT_SETTINGS.agents.defaultMode);
    expect(customModelsOf(next, "claude").map((m) => m.id)).toEqual(["opus[1m]"]);
    expect(customModelsOf(next, "codex").map((m) => m.id)).toEqual(["gpt-preview"]);

    const emptied = applySettingsPatch(next, { agents: { customModels: [] } });
    expect(customModelsOf(emptied, "claude")).toEqual([]);
  });

  it("rejects an empty id and an unknown agent", () => {
    for (const model of [
      { agent: "claude", id: "" },
      { agent: "unknown-agent", id: "flash" },
    ])
      expect(() =>
        Schema.decodeUnknownSync(SettingsPatch)({ agents: { customModels: [model] } }),
      ).toThrow();
  });
});

describe("composer.sendKey", () => {
  it("defaults to Enter, patches in, and rejects anything else", () => {
    expect(DEFAULT_SETTINGS.composer).toBeUndefined();
    expect(sendKeyOf(DEFAULT_SETTINGS)).toBe("enter");
    const patch = Schema.decodeUnknownSync(SettingsPatch)({ composer: { sendKey: "modEnter" } });
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, next);
    expect(sendKeyOf(next)).toBe("modEnter");
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ composer: { sendKey: "shiftEnter" } }),
    ).toThrow();
  });
});

describe("helpers", () => {
  it("defaults fresh and unset settings to local automatic without new consent", () => {
    for (const helpers of [undefined, { enabled: true }, { dailyBudgetUsd: 0.5 }]) {
      const settings = { ...DEFAULT_SETTINGS, ...(helpers === undefined ? {} : { helpers }) };
      expect(helperSource(settings)).toBe("automatic");
      expect(helperLocalFallback(settings)).toBe("automatic");
      expect(helperLocalContextAllowed(settings, "claude", "title")).toBe(false);
      expect(helperLocalContextAllowed(settings, "codex", "recap")).toBe(false);
    }
  });

  it("preserves explicit destination/model choices and keeps consent provider-scoped", () => {
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      helpers: {
        source: "claude",
        claudeModel: "synthetic-haiku",
        codexModel: "synthetic-luna",
        claudeContext: "opening",
        codexContext: "conversation",
      },
    });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, next);
    expect(helperSource(next)).toBe("claude");
    expect(helperLocalFallback(next)).toBe("none");
    expect(helperLocalContextAllowed(next, "claude", "title")).toBe(true);
    expect(helperLocalContextAllowed(next, "claude", "recap")).toBe(false);
    expect(helperLocalContextAllowed(next, "codex", "recap")).toBe(true);
    const changed = applySettingsPatch(next, {
      helpers: { source: "codex", localFallback: "automatic", codexContext: "off" },
    });
    expect(changed.helpers?.claudeModel).toBe("synthetic-haiku");
    expect(helperLocalFallback(changed)).toBe("automatic");
    expect(helperLocalContextAllowed(changed, "codex", "title")).toBe(false);
    const gateway = applySettingsPatch(changed, { helpers: { source: "gateway" } });
    expect(helperSource(gateway)).toBe("gateway");
    expect(helperLocalFallback(gateway)).toBe("automatic");
    const reset = applySettingsPatch(gateway, {
      helpers: { source: null, claudeContext: null, localFallback: null },
    });
    expect(helperSource(reset)).toBe("automatic");
    expect(helperLocalContextAllowed(reset, "claude", "title")).toBe(false);
  });

  it("is on unless turned off, feature by feature or all at once", () => {
    expect(helperOn(DEFAULT_SETTINGS, "suggest")).toBe(true);
    expect(helperDailyBudgetUsd(DEFAULT_SETTINGS)).toBe(2);
    expect(helperHourlyCalls(DEFAULT_SETTINGS)).toBe(400);
    const patch = Schema.decodeUnknownSync(SettingsPatch)({
      helpers: { stuck: false, dailyBudgetUsd: 0.5 },
    });
    expectRoundTrip(SettingsPatch, patch);
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expectRoundTrip(Settings, next);
    expect(helperOn(next, "stuck")).toBe(false);
    expect(helperOn(next, "recap")).toBe(true);
    expect(helperDailyBudgetUsd(next)).toBe(0.5);
    const off = applySettingsPatch(next, {
      helpers: { enabled: false, stuck: null, dailyBudgetUsd: null },
    });
    expect(helperOn({ ...off, helpers: { stuck: true } }, "stuck")).toBe(true);
    expect(helperOn(off, "title")).toBe(false);
    expect(helperDailyBudgetUsd(off)).toBe(2);
    expect(helperOn(DEFAULT_SETTINGS, "wait")).toBe(true);
    const noWait = Schema.decodeUnknownSync(SettingsPatch)({ helpers: { wait: false } });
    expectRoundTrip(SettingsPatch, noWait);
    const quiet = applySettingsPatch(DEFAULT_SETTINGS, noWait);
    expectRoundTrip(Settings, quiet);
    expect(helperOn(quiet, "wait")).toBe(false);
    expect(helperOn(applySettingsPatch(quiet, { helpers: { wait: null } }), "wait")).toBe(true);
    expect(() =>
      Schema.decodeUnknownSync(SettingsPatch)({ helpers: { dailyBudgetUsd: 0 } }),
    ).toThrow();
  });
});

describe("personal settings", () => {
  const grid = { preset: "1" as const, panes: [null] };

  it("names the pane grid, and nothing the server acts on", () => {
    expect(PERSONAL_SETTINGS.map(personalSettingKey)).toEqual(["layout.grid"]);
    expect(isPersonalSetting(["layout", "grid"])).toBe(true);
    expect(isPersonalSetting(["reading", "width"])).toBe(true);
    for (const path of [["layout"], ["layout", "settleAfterDays"], ["grid"], ["logLevel"]])
      expect(isPersonalSetting(path)).toBe(false);
  });

  it("splits a patch into a person's own part and the shared part", () => {
    expect(
      splitSettingsPatch({ layout: { grid, focusMode: true }, logLevel: "debug" }, false),
    ).toEqual({
      personal: { layout: { grid } },
      shared: { layout: { focusMode: true }, logLevel: "debug" },
    });
    expect(splitSettingsPatch({ layout: { grid: null } }, false)).toEqual({
      personal: { layout: { grid: null } },
      shared: {},
    });
    expect(splitSettingsPatch({ logLevel: "debug" }, true)).toEqual({
      personal: {},
      shared: { logLevel: "debug" },
    });
  });

  it("counts how the app looks as a person's own only where they signed in", () => {
    const patch = { reading: { width: "wide" as const }, layout: { grid, settleAfterDays: 3 } };
    expect(splitSettingsPatch(patch, true)).toEqual({
      personal: { reading: { width: "wide" }, layout: { grid } },
      shared: { layout: { settleAfterDays: 3 } },
    });
    expect(splitSettingsPatch(patch, false)).toEqual({
      personal: { layout: { grid } },
      shared: { reading: { width: "wide" }, layout: { settleAfterDays: 3 } },
    });
  });

  it("drops the personal settings from what is shared, and keeps the rest", () => {
    const settings = applySettingsPatch(DEFAULT_SETTINGS, { layout: { grid, focusMode: true } });
    expect(withoutPersonalSettings(settings).layout).toEqual({ focusMode: true });
    expect(withoutPersonalSettings(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });
});
