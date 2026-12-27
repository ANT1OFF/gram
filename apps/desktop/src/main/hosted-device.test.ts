import { describe, expect, it } from "vitest";
import { type HostedDevice, runCommand } from "@gram/shell/modules/device";
import {
  agentHomes,
  createDeviceHost,
  embeddingFromMessage,
  type MadeDevice,
} from "./hosted-device.ts";

const fakeDevice = (log: Array<string>, name: string, ended?: () => void): MadeDevice => ({
  device: {
    close: async () => {
      log.push(`close ${name}`);
    },
  } as unknown as HostedDevice,
  end: () => {
    log.push(`end ${name}`);
    ended?.();
  },
});

describe("the personal device in the main process", () => {
  it.skipIf(process.platform === "win32").each(["stop", "close"] as const)(
    "kills running commands on %s without waiting for the grace timer",
    async (action) => {
      const host = createDeviceHost({
        ready: async () => {},
        make: async () => fakeDevice([], "device"),
        failed: (error) => {
          throw error;
        },
      });
      const running = runCommand({
        command: "trap '' TERM; sleep 15",
        cwd: process.cwd(),
        env: { PATH: "/usr/bin:/bin" },
        secrets: [],
        timeoutMs: 10000,
        signal: new AbortController().signal,
      });
      await host[action]();
      expect(await running).toMatchObject({ signal: "SIGKILL", timedOut: false });
    },
  );

  it("reads only the server's embedding message", () => {
    expect(embeddingFromMessage({ type: "embedding", on: true })).toBe(true);
    expect(embeddingFromMessage({ type: "embedding", on: false })).toBe(false);
    for (const other of [null, "embedding", { type: "embedding" }, { type: "logLevel", on: true }])
      expect(embeddingFromMessage(other)).toBeNull();
  });

  it("is made only while the setting is on, and once the app is ready", async () => {
    const log: Array<string> = [];
    let made = 0;
    const waiting = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    let changed = Promise.withResolvers<void>();
    const host = createDeviceHost({
      ready: () => {
        waiting.resolve();
        return ready.promise;
      },
      make: async () => fakeDevice(log, `d${(made += 1)}`, ended.resolve),
      changed: () => changed.resolve(),
      failed: (error) => log.push(`failed ${String(error)}`),
    });
    expect(host.device()).toBeUndefined();
    host.setEmbedding(true);
    await waiting.promise;
    expect(made).toBe(0);
    ready.resolve();
    await changed.promise;
    expect(host.device()).toBeDefined();
    host.setEmbedding(false);
    await ended.promise;
    expect(host.device()).toBeUndefined();
    expect(log).toEqual(["close d1", "end d1"]);
    changed = Promise.withResolvers<void>();
    host.setEmbedding(true);
    await changed.promise;
    expect(made).toBe(2);
  });

  it("keeps none made after a quit, or after the setting went off while it was made", async () => {
    const log: Array<string> = [];
    const started = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const { promise: making, resolve: finish } = Promise.withResolvers<MadeDevice>();
    const host = createDeviceHost({
      ready: async () => undefined,
      make: () => {
        started.resolve();
        return making;
      },
      failed: () => undefined,
    });
    host.setEmbedding(true);
    await started.promise;
    host.setEmbedding(false);
    finish(fakeDevice(log, "late", ended.resolve));
    await ended.promise;
    expect(host.device()).toBeUndefined();
    expect(log).toEqual(["close late", "end late"]);

    const made = Promise.withResolvers<void>();
    const quitting = createDeviceHost({
      ready: async () => undefined,
      make: async () => fakeDevice(log, "q"),
      changed: made.resolve,
      failed: () => undefined,
    });
    quitting.setEmbedding(true);
    await made.promise;
    await quitting.close();
    expect(quitting.device()).toBeUndefined();
    quitting.setEmbedding(false);
    quitting.setEmbedding(true);
    await quitting.close();
    expect(quitting.device()).toBeUndefined();
    expect(log).toEqual(["close late", "end late", "close q", "end q"]);
  });

  it("tells a device still being made that the app quits, so it stops restoring and settles", async () => {
    const log: Array<string> = [];
    const started = Promise.withResolvers<AbortSignal>();
    const host = createDeviceHost({
      ready: async () => undefined,
      // Made once it is told to stop, as a restore stuck on a slow server is.
      make: (stopping) => {
        started.resolve(stopping);
        return new Promise((done) =>
          stopping.addEventListener("abort", () => done(fakeDevice(log, "slow")), { once: true }),
        );
      },
      failed: () => undefined,
    });
    host.setEmbedding(true);
    const told = await started.promise;
    expect(told.aborted).toBe(false);
    await host.close();
    expect(told.aborted).toBe(true);
    expect(log).toEqual(["close slow", "end slow"]);
  });

  it("reports a device that didn't start, and tries again when the setting comes back", async () => {
    const failures: Array<unknown> = [];
    let attempts = 0;
    let failed = Promise.withResolvers<void>();
    const host = createDeviceHost({
      ready: async () => undefined,
      make: async () => {
        attempts += 1;
        throw new Error("no");
      },
      failed: (error) => {
        failures.push(error);
        failed.resolve();
      },
    });
    host.setEmbedding(true);
    await failed.promise;
    expect(failures).toHaveLength(1);
    failed = Promise.withResolvers<void>();
    host.setEmbedding(false);
    host.setEmbedding(true);
    await failed.promise;
    expect(attempts).toBe(2);
    expect(failures).toHaveLength(2);
  });

  it("names the agents' homes, never a relative one", () => {
    expect(
      agentHomes({ CLAUDE_CONFIG_DIR: "/opt/claude", CODEX_HOME: "relative", HOME: "/home/a" }),
    ).toEqual(process.platform === "win32" ? [] : ["/opt/claude"]);
  });
});

describe("the device across an update", () => {
  it("stops for the update, and comes back when the restarted server says the setting is on", async () => {
    const log: Array<string> = [];
    let made = 0;
    let changed = Promise.withResolvers<void>();
    const host = createDeviceHost({
      ready: async () => undefined,
      make: async () => fakeDevice(log, `u${(made += 1)}`),
      changed: () => changed.resolve(),
      failed: () => undefined,
    });
    host.setEmbedding(true);
    await changed.promise;
    await host.stop();
    expect(host.device()).toBeUndefined();
    expect(log).toEqual(["close u1", "end u1"]);
    changed = Promise.withResolvers<void>();
    host.setEmbedding(true);
    await changed.promise;
    expect(host.device()).toBeDefined();
    expect(made).toBe(2);
  });
});
