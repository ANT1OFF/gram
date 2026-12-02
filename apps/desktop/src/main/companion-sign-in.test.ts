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
    expect(
      signIn.accept({ type: "companion.signedIn", id: asked?.["id"], token: "companion" }),
    ).toBe(true);
    const booted = new URL((await url) ?? "");
    expect(booted.origin).toBe("http://127.0.0.1:4100");
    expect(booted.searchParams.get("boot")).toBe("companion");
    expect(booted.href).not.toContain("launch-token");
  });

  it("asks again when an answer is late, and boots with the last answer", async () => {
    const { signIn, posted, timers } = setup();
    const url = signIn.signIn();
    timers.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(posted).toHaveLength(2);
    expect(
      signIn.accept({ type: "companion.signedIn", id: posted[0]?.["id"], token: "late" }),
    ).toBe(true);
    signIn.accept({ type: "companion.signedIn", id: posted[1]?.["id"], token: "fresh" });
    expect(new URL((await url) ?? "").searchParams.get("boot")).toBe("fresh");
  });

  it("gives no URL when the server never answers or isn't up", async () => {
    const { signIn, posted, timers } = setup();
    const url = signIn.signIn();
    for (let tick = 0; tick < 20 && timers.length > 0; tick += 1) {
      timers.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(await url).toBeUndefined();
    expect(posted.length).toBeGreaterThan(1);
    expect(await setup(() => undefined).signIn.signIn()).toBeUndefined();
  });

  it("takes only its own answers, and signs out on the server", () => {
    const { signIn, posted } = setup();
    expect(signIn.accept({ type: "boot", url: APP_URL })).toBe(false);
    signIn.signOut();
    expect(posted).toEqual([{ type: "companion.signOut" }]);
  });
});
