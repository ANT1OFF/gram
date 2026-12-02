import { describe, expect, it } from "vitest";

import { createCompanionSignIn } from "./companion-sign-in.ts";

const APP_URL = "http://127.0.0.1:4100/?boot=launch-token";

const setup = (appUrl: () => string | undefined = () => APP_URL) => {
  const posted: Array<Record<string, unknown>> = [];
  const timers: Array<() => void> = [];
  const signIn = createCompanionSignIn({
    post: (message) => posted.push(message as Record<string, unknown>),
    appUrl,
    setTimeout: (run) => timers.push(run),
  });
  return { signIn, posted, timers };
};

describe("the companion's sign-in, from main", () => {
  it("asks the server and boots with its token in place of the launch's", async () => {
    const { signIn, posted } = setup();
    const url = signIn.signIn();
    const asked = posted[0];
    expect(asked).toMatchObject({ type: "companion.signIn" });
    expect(signIn.accept({ type: "companion.signedIn", id: asked?.["id"], token: "companion" })).toBe(
      true,
    );
    const booted = new URL((await url) ?? "");
    expect(booted.origin).toBe("http://127.0.0.1:4100");
    expect(booted.searchParams.get("boot")).toBe("companion");
    expect(booted.href).not.toContain("launch-token");
  });

  it("gives no URL when the server doesn't answer or isn't up", async () => {
    const { signIn, timers } = setup();
    const url = signIn.signIn();
    for (const run of timers) run();
    expect(await url).toBeUndefined();
    expect(await setup(() => undefined).signIn.signIn()).toBeUndefined();
  });

  it("takes only its own answers, and signs out on the server", () => {
    const { signIn, posted } = setup();
    expect(signIn.accept({ type: "boot", url: APP_URL })).toBe(false);
    signIn.signOut();
    expect(posted).toEqual([{ type: "companion.signOut" }]);
  });
});
