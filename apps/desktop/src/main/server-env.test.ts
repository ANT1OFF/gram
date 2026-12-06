import { expect, test } from "vitest";
import { APP_EXECUTABLE_ENV } from "@gram/server/host/launch-args";
import { inheritedServerEnv } from "./server-env.ts";

const app = "/Applications/Gram.app/Contents/MacOS/Gram";
const named = { [APP_EXECUTABLE_ENV]: app };
const env = { GRAM_FAKE_AGENT: "1", GRAM_FAKE_AGENT_REPLY: "echo", PATH: "/usr/bin" };

test("a packaged build ignores the fake agent's variables and keeps the rest", () => {
  expect(inheritedServerEnv(env, { packaged: true, smoke: false }, app)).toEqual({
    PATH: "/usr/bin",
    ...named,
  });
});

test("a packaged --smoke run keeps the fake, as the release's packaged check needs", () => {
  expect(inheritedServerEnv(env, { packaged: true, smoke: true }, app)).toEqual({
    ...env,
    ...named,
  });
});

test("an unpackaged build keeps the fake, for dev and e2e", () => {
  expect(inheritedServerEnv(env, { packaged: false, smoke: false }, app)).toEqual({
    ...env,
    ...named,
  });
});

test("every build drops the container's listen variables, so the desktop stays on loopback", () => {
  const container = { GRAM_CONTAINER: "1", GRAM_LISTEN_HOST: "0.0.0.0", PATH: "/usr/bin" };
  for (const options of [
    { packaged: true, smoke: false },
    { packaged: true, smoke: true },
    { packaged: false, smoke: false },
  ]) {
    expect(inheritedServerEnv(container, options, app)).toEqual({ PATH: "/usr/bin", ...named });
  }
});

test("names the app's own executable for the server, over one the shell set", () => {
  const shell = { PATH: "/usr/bin", [APP_EXECUTABLE_ENV]: "/tmp/elsewhere" };
  expect(inheritedServerEnv(shell, { packaged: true, smoke: false }, app)).toEqual({
    PATH: "/usr/bin",
    ...named,
  });
});
