import { afterAll, vi } from "vitest";

// Keep the worker and native dependencies warm. Re-evaluate the workspace graph before
// collection so each file gets its own state and registers its own cleanup hooks.
vi.resetModules();

const environment = { ...process.env };
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(environment, name)) delete process.env[name];
  }
  Object.assign(process.env, environment);
});
