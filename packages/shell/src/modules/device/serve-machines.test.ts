import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkerMachineRelayMessage } from "@gram/contracts";
import { RELAY_STOPPING_CLOSE_CODE } from "@gram/contracts/host";

import type { HostedDevice } from "./hosted-device.ts";
import {
  answerWorkerMachines,
  makeWorkerMachineRelays,
  RELAY_LEASE_MS,
  type RelaySocket,
} from "./serve-machines.ts";

const LOGO = `data:image/svg+xml;base64,${btoa("<svg/>")}`;
const ORIGIN = "https://hosted.example.test";
const NAME = "worker-0123456789";
const HEADERS = {
  "x-gram-host-id": "m-0123456789abcdef01234567",
  "x-gram-host-time": "1",
  "x-gram-host-nonce": "0".repeat(32),
  "x-gram-host-signature": "c2lnbmVk",
};

/** A relay socket the test drives: what the app sent on it, and the events it fires. */
const fakeSocket = (answersClose = true) => {
  const listeners = new Map<string, Array<(event: never) => void>>();
  const sent: Array<string | Uint8Array> = [];
  const closed: Array<{ code?: number; reason?: string }> = [];
  const fire = (type: string, event: unknown) => {
    for (const listener of listeners.get(type) ?? []) listener(event as never);
  };
  const socket: RelaySocket = {
    binaryType: "blob",
    readyState: 1,
    send: (data) => sent.push(data),
    close: (code, reason) => {
      // As Node's WebSocket: only 1000 and 3000–4999 may be sent.
      if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999))
        throw new Error("InvalidAccessError");
      closed.push({
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      });
      if (answersClose) fire("close", { code, reason });
    },
    addEventListener: (type, listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  return { socket, sent, closed, fire };
};

const deviceFor = (
  dials: Array<{ origin: string; name: string }>,
  covered: { on: boolean; lease?: boolean } = { on: true },
  answer: unknown = { name: NAME },
) =>
  ({
    workerMachineRelayAllowed: () => covered.on,
    workerMachineRelayLease: async () => covered.lease ?? covered.on,
    workerMachineRelayDial: async (origin: string, name: string) => {
      dials.push({ origin, name });
      return {
        ok: true,
        url: `wss://hosted.example.test/worker-machines/connect?name=${name}`,
        headers: { authorization: "DPoP synthetic" },
      };
    },
    workerMachineServer: () => ({ ok: true, server: { origin: ORIGIN, server: "Example" } }),
    workerMachineLogo: async (origin: string) => (origin === ORIGIN ? LOGO : undefined),
    workerMachineMarks: () => [],
    workerMachineCall: async () => ({ ok: true, status: 202, body: answer }),
  }) as unknown as HostedDevice;

afterEach(() => {
  vi.useRealTimers();
});

describe("a worker machine's relay", () => {
  it("passes the host's dial and its frames to the server, the server's back, and dials again when it ends", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const opened: Array<
      { url: string; headers: Record<string, string> } & ReturnType<typeof fakeSocket>
    > = [];
    const posted: WorkerMachineRelayMessage[] = [];
    const relays = makeWorkerMachineRelays({
      watch: false,
      device: () => deviceFor(dials),
      post: (message) => message.type === "machines.signins" || posted.push(message),
      open: (url, headers) => {
        const made = fakeSocket();
        opened.push({ url, headers, ...made });
        return made.socket;
      },
    });
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toEqual([{ origin: ORIGIN, name: NAME }]);
    const first = opened[0]!;
    expect(first.headers).toEqual({ authorization: "DPoP synthetic" });
    expect(first.socket.binaryType).toBe("arraybuffer");
    first.fire("open", {});
    first.fire("message", { data: JSON.stringify({ dial: { headers: HEADERS } }) });
    expect(posted).toEqual([
      {
        type: "machines.relay.dial",
        conn: expect.any(String),
        origin: ORIGIN,
        name: NAME,
        headers: HEADERS,
      },
    ]);
    const conn = (posted[0] as { conn: string }).conn;
    const bytes = new Uint8Array([1, 2, 3]);
    first.fire("message", { data: bytes.buffer });
    expect(posted[1]).toEqual({ type: "machines.relay.frame", conn, data: bytes });
    relays.fromServer({ type: "machines.relay.frame", conn, data: "hello" });
    expect(first.sent).toEqual(["hello"]);
    // The server ends it: closed with its code, said once, and dialled again after a wait.
    relays.fromServer({ type: "machines.relay.end", conn, code: 4401, reason: "unauthorized" });
    expect(first.closed).toEqual([{ code: 4401, reason: "unauthorized" }]);
    expect(posted.filter((each) => each.type === "machines.relay.end")).toEqual([
      { type: "machines.relay.end", conn },
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toHaveLength(2);
    // Once the server stops wanting it, it is closed and never dialled again.
    relays.unrelay(NAME);
    expect(opened[1]!.closed).toEqual([{ code: 1000, reason: "no longer relayed" }]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dials).toHaveLength(2);
  });

  it("dials again when the server went silent, and hears nothing more from that connection", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const opened: Array<ReturnType<typeof fakeSocket>> = [];
    const posted: Array<{ type: string }> = [];
    const covered = { on: true };
    const relays = makeWorkerMachineRelays({
      watch: false,
      device: () => deviceFor(dials, covered),
      post: (message) => message.type === "machines.signins" || posted.push(message),
      open: () => {
        const made = fakeSocket(false);
        opened.push(made);
        return made.socket;
      },
    });
    const dial = { data: JSON.stringify({ dial: { headers: HEADERS } }) };
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.fire("open", {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opened[0]!.closed).toEqual([{ code: 4408, reason: "no dial came through" }]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(dials).toHaveLength(2);

    opened[1]!.fire("open", {});
    opened[1]!.fire("message", dial);
    covered.on = false;
    relays.revalidate();
    covered.on = true;
    opened[1]!.fire("message", { data: "late" });
    opened[1]!.fire("close", { code: 1006 });
    expect(posted.map(({ type }) => type)).toEqual(["machines.relay.dial", "machines.relay.end"]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(dials).toHaveLength(3);
    relays.close();
  });

  it("closes a relay whose first frame isn't a host's dial, and passes nothing from it", async () => {
    vi.useFakeTimers();
    const posted: WorkerMachineRelayMessage[] = [];
    const opened: Array<ReturnType<typeof fakeSocket>> = [];
    const relays = makeWorkerMachineRelays({
      watch: false,
      device: () => deviceFor([]),
      post: (message) => message.type === "machines.signins" || posted.push(message),
      open: () => {
        const made = fakeSocket();
        opened.push(made);
        return made.socket;
      },
    });
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.fire("message", {
      data: JSON.stringify({ dial: { headers: { authorization: "x" } } }),
    });
    expect(opened[0]!.closed).toEqual([
      { code: 4400, reason: "the relay's first frame isn't a dial" },
    ]);
    expect(posted).toEqual([]);
    relays.close();
  });
});

describe("the server's worker machine requests", () => {
  it("answers which server, and makes a call only of a known kind", async () => {
    const relays = makeWorkerMachineRelays({
      watch: false,
      device: () => undefined,
      post: () => undefined,
    });
    const device = deviceFor([]);
    expect(
      await answerWorkerMachines(
        { type: "machines.request", id: "1", op: "server" },
        device,
        relays,
      ),
    ).toEqual({
      type: "machines.response",
      id: "1",
      result: { ok: true, server: { origin: ORIGIN, server: "Example", logo: LOGO } },
    });
    expect(
      await answerWorkerMachines(
        {
          type: "machines.request",
          id: "2",
          op: "call",
          origin: ORIGIN,
          call: "start",
          body: { name: NAME },
        },
        device,
        relays,
      ),
    ).toMatchObject({ result: { ok: true, status: 202 } });
    expect(
      await answerWorkerMachines(
        {
          type: "machines.request",
          id: "3",
          op: "call",
          origin: ORIGIN,
          call: "delete-everything",
          body: {},
        },
        device,
        relays,
      ),
    ).toMatchObject({ result: { ok: false } });
    expect(
      await answerWorkerMachines(
        { type: "machines.request", id: "4", op: "server" },
        undefined,
        relays,
      ),
    ).toMatchObject({ result: { ok: false, why: "Hosted features are off in this app." } });
  });
});

const harness = (device: () => HostedDevice | undefined) => {
  const opened: Array<ReturnType<typeof fakeSocket>> = [];
  const posted: WorkerMachineRelayMessage[] = [];
  const relays = makeWorkerMachineRelays({
    watch: false,
    device,
    post: (message) => message.type === "machines.signins" || posted.push(message),
    open: () => {
      const made = fakeSocket();
      opened.push(made);
      return made.socket;
    },
  });
  return { relays, opened, posted };
};

describe("the relays the app keeps", () => {
  const OTHER = "worker-abcdef0123";

  it("keeps what to carry while the sign-in is still being restored, and dials it once there", async () => {
    vi.useFakeTimers();
    let device: HostedDevice | undefined;
    const dials: Array<{ origin: string; name: string }> = [];
    const { relays, opened } = harness(() => device);
    expect(
      await answerWorkerMachines(
        {
          type: "machines.request",
          id: "1",
          op: "relays",
          machines: [{ origin: ORIGIN, name: NAME }],
          fresh: true,
        },
        undefined,
        relays,
      ),
    ).toMatchObject({ result: { ok: true } });
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(0);
    device = deviceFor(dials);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toEqual([{ origin: ORIGIN, name: NAME }]);
    expect(opened).toHaveLength(1);
    relays.close();
  });

  it("dials again at once, its wait reset, when the relay server closes it as it stops", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const { relays, opened } = harness(() => deviceFor(dials));
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    // Three dials that never open: the wait has grown to 8 seconds.
    for (const wait of [2_000, 4_000, 8_000]) {
      opened.at(-1)!.fire("close", { code: 1006 });
      await vi.advanceTimersByTimeAsync(wait);
    }
    expect(dials).toHaveLength(4);
    // One that carries a host's dial, which the relay server closes as it stops.
    opened.at(-1)!.fire("open", {});
    opened.at(-1)!.fire("message", { data: JSON.stringify({ dial: { headers: HEADERS } }) });
    opened.at(-1)!.fire("close", { code: RELAY_STOPPING_CLOSE_CODE });
    await vi.advanceTimersByTimeAsync(0);
    // Before, it waited 16 seconds here.
    expect(dials).toHaveLength(5);
    opened.at(-1)!.fire("close", { code: 1006 });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(dials).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(dials).toHaveLength(6);
    // One that never carried a dial waits as any other, so a stopping relay server isn't hammered.
    opened.at(-1)!.fire("open", {});
    opened.at(-1)!.fire("close", { code: RELAY_STOPPING_CLOSE_CODE });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(dials).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(dials).toHaveLength(7);
    relays.close();
  });

  it("dials every live relay again for a server that just started", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const { relays, opened } = harness(() => deviceFor(dials));
    relays.sync([{ origin: ORIGIN, name: NAME }], false);
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.fire("open", {});
    // The same list from a new server: its connection is the old server's, so it starts again.
    relays.sync([{ origin: ORIGIN, name: NAME }], true);
    expect(opened[0]!.closed).toEqual([{ code: 4503, reason: "Gram restarted" }]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toHaveLength(2);
    relays.close();
  });

  it("stops the relays a list leaves out", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const { relays, opened } = harness(() => deviceFor(dials));
    relays.sync(
      [
        { origin: ORIGIN, name: NAME },
        { origin: ORIGIN, name: OTHER },
      ],
      false,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(2);
    relays.sync([{ origin: ORIGIN, name: NAME }], false);
    expect(opened[1]!.closed).toEqual([{ code: 1000, reason: "no longer relayed" }]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dials.filter((each) => each.name === OTHER)).toHaveLength(1);
    relays.close();
  });

  it("closes a live relay once the sign-in no longer covers it, and dials none until it does", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const covered = { on: true };
    const { relays, opened } = harness(() => deviceFor(dials, covered));
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    covered.on = false;
    relays.revalidate();
    expect(opened[0]!.closed).toEqual([{ code: 4401, reason: "signed out" }]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dials).toHaveLength(1);
    covered.on = true;
    // Within the longest wait between dials, and before a dial with no host behind it times out.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(dials).toHaveLength(2);
    relays.close();
  });

  it("tells the server each time the sign-ins' marks change, and only then", () => {
    const marks = [
      { origin: ORIGIN, account: "mark-own-0123456789", formerAccounts: [] as string[] },
    ];
    const told: unknown[] = [];
    const relays = makeWorkerMachineRelays({
      watch: false,
      device: () => ({ ...deviceFor([]), workerMachineMarks: () => marks }),
      post: (message) => told.push(message),
    });
    relays.revalidate();
    relays.revalidate();
    expect(told).toEqual([{ type: "machines.signins" }]);
    // A renewal gives the sign-in its organisation's mark: the server is told, so it moves
    // what the former one holds now, not at its next pass.
    marks[0] = {
      origin: ORIGIN,
      account: "mark-org-0123456789",
      formerAccounts: ["mark-own-0123456789"],
    };
    relays.revalidate();
    expect(told).toHaveLength(2);
    relays.close();
  });

  it("ends a live relay whose sign-in can no longer be renewed, at its next lease", async () => {
    vi.useFakeTimers();
    const dials: Array<{ origin: string; name: string }> = [];
    const covered: { on: boolean; lease?: boolean } = { on: true };
    const { relays, opened } = harness(() => deviceFor(dials, covered));
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.fire("open", {});
    opened[0]!.fire("message", { data: JSON.stringify({ dial: { headers: HEADERS } }) });
    // Still signed in as far as the app knows, but the renewal fails: expired, or revoked there.
    covered.lease = false;
    await vi.advanceTimersByTimeAsync(RELAY_LEASE_MS);
    expect(opened[0]!.closed).toEqual([{ code: 4401, reason: "sign-in ended" }]);
    relays.close();
  });

  it("keeps a live relay whose lease renews", async () => {
    vi.useFakeTimers();
    const { relays, opened } = harness(() => deviceFor([]));
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    opened[0]!.fire("open", {});
    opened[0]!.fire("message", { data: JSON.stringify({ dial: { headers: HEADERS } }) });
    await vi.advanceTimersByTimeAsync(RELAY_LEASE_MS * 3);
    expect(opened[0]!.closed).toEqual([]);
    relays.close();
  });

  it("closes a relay that sends a frame too large with a code it can send", async () => {
    vi.useFakeTimers();
    const { relays, opened } = harness(() => deviceFor([]));
    relays.relay(ORIGIN, NAME);
    await vi.advanceTimersByTimeAsync(0);
    expect(() =>
      opened[0]!.fire("message", { data: "x".repeat(16 * 1024 * 1024 + 1) }),
    ).not.toThrow();
    expect(opened[0]!.closed).toEqual([{ code: 4009, reason: "frame too large" }]);
    relays.close();
  });

  it("passes on only the fields the server reads of an answer", async () => {
    const relays = makeWorkerMachineRelays({
      device: () => undefined,
      post: () => undefined,
      watch: false,
    });
    const device = deviceFor(
      [],
      { on: true },
      { name: NAME, access_token: "echoed", message: "Started." },
    );
    expect(
      await answerWorkerMachines(
        {
          type: "machines.request",
          id: "9",
          op: "call",
          origin: ORIGIN,
          call: "start",
          body: { name: NAME },
        },
        device,
        relays,
      ),
    ).toEqual({
      type: "machines.response",
      id: "9",
      result: { ok: true, status: 202, body: { name: NAME, message: "Started." } },
    });
  });
});

describe("the codes a server's answers carry", () => {
  it("carries only structured incident fields from provider status", async () => {
    const relays = makeWorkerMachineRelays({
      device: () => undefined,
      post: () => undefined,
      watch: false,
    });
    const ask = (computeIncident: unknown) =>
      answerWorkerMachines(
        {
          type: "machines.request",
          id: "c",
          op: "call",
          origin: ORIGIN,
          call: "status",
          body: { name: NAME },
        },
        deviceFor([], { on: true }, { phase: "running", computeIncident }),
        relays,
      );
    const at = "2027-01-15T08:00:00Z";
    expect(
      await ask({
        kind: "evicted",
        at,
        generation: 2,
        resource: "ephemeral-storage",
        detail: "private",
      }),
    ).toEqual({
      type: "machines.response",
      id: "c",
      result: {
        ok: true,
        status: 202,
        body: {
          phase: "running",
          computeIncident: {
            kind: "evicted",
            at: Date.parse(at),
            generation: 2,
            resource: "ephemeral-storage",
          },
        },
      },
    });
    const invalid = await ask({ kind: "evicted", at: "soon", generation: 2 });
    expect(invalid).not.toHaveProperty("result.body.computeIncident");
  });

  it("reach this machine's server for each call that reads them", async () => {
    const relays = makeWorkerMachineRelays({
      device: () => undefined,
      post: () => undefined,
      watch: false,
    });
    for (const [call, body] of [
      ["start", { code: "released" }],
      ["start", { code: "name_in_use", message: "Used." }],
      ["release", { code: "not_found" }],
      ["stop", { code: "not_found", stopped: false }],
      // The run a start made, and a status saw, for a later stop or release to be fenced to.
      ["start", { name: NAME, sandboxId: "sbx_1", generation: 2 }],
      ["status", { phase: "running", sandboxId: "sbx_1", generation: 2 }],
      // A fence that held a call back, and a release that so changed nothing.
      ["stop", { code: "superseded", stopped: false }],
      ["stop", { code: "expired", stopped: false }],
      ["release", { code: "superseded", known: true, applied: false }],
      // The machine provider asking to move a machine, and how its move went.
      ["status", { phase: "running", moveRequested: "2027-01-15T08:00:00Z" }],
      ["move", { moved: true }],
      ["move", { moved: false, code: "not_movable" }],
      ["pause", { paused: true }],
      ["pause", { paused: false, code: "shared" }],
    ] as const) {
      const device = deviceFor([], { on: true }, body);
      expect(
        await answerWorkerMachines(
          {
            type: "machines.request",
            id: "c",
            op: "call",
            origin: ORIGIN,
            call,
            body: { name: NAME },
          },
          device,
          relays,
        ),
        call,
      ).toMatchObject({ result: { ok: true, body } });
    }
  });
});
