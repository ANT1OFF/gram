import { describe, expect, it } from "vitest";

import { companionChannelsOnly } from "./companion-ipc.ts";

const appSession = { name: "app" };
const companionSession = { name: "companion" };
const from = (session: object) => ({ sender: { session } }) as never;

describe("the app's IPC, as the companion window reaches it", () => {
  const trusted = companionChannelsOnly(
    () => true,
    () => companionSession,
  );

  it("answers the companion window on its own channels, notifications and dictation only", () => {
    for (const channel of [
      "gram:companion-fit",
      "gram:notify",
      "gram:notification-withdraw",
      "gram:speech-open",
      "gram:microphone-request",
    ])
      expect(trusted(from(companionSession), channel)).toBe(true);
    for (const channel of [
      "gram:open-external",
      "gram:updates-install",
      "gram:launch-at-login-set",
      "gram:window-open",
      "gram:speech-model-install",
      "gram:speech-model-remove",
    ])
      expect(trusted(from(companionSession), channel)).toBe(false);
  });

  it("leaves the app's own windows as they were", () => {
    expect(trusted(from(appSession), "gram:updates-install")).toBe(true);
    expect(
      companionChannelsOnly(
        () => false,
        () => companionSession,
      )(from(appSession), "gram:companion-fit"),
    ).toBe(false);
  });
});
