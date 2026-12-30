import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  HOST_PROTOCOL_VERSION,
  type HostFolderChecked,
  HostId,
  InvalidState,
  NotFound,
  ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { removeDir, tempDir } from "../git/test-repo.ts";
import { fingerprintOf, generateHostKey, hostIdOf } from "../host/machine-keys.ts";
import { type DialAccess, memoryMachineStore } from "../host/paired-machines.ts";
import type { HostFolders } from "../host/folders.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { SIGN_IN_FRESH_MS, UPKEEP_FRESH_MS } from "../host/status-check.ts";
import { HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import {
  MACHINES_FOLDERS_BROWSE_PATH,
  MACHINES_FOLDERS_CHECK_PATH,
  MACHINES_LIST_PATH,
  MACHINES_READMIT_PATH,
  MACHINES_REMOVE_PATH,
  MACHINES_SSH_JOIN_PATH,
  MACHINES_UPDATE_PATH,
  machineManagement,
} from "./machine-routes.ts";
import type { RemoteAccess } from "./remote-access.ts";

const ORIGIN = "https://studio.example-tailnet.ts.net";
const REMOTE = { host: "studio.example-tailnet.ts.net", origin: ORIGIN } as RemoteAccess;
const MOVED = `gram-host: This machine already joined ${ORIGIN}; moving its service to this app.`;

/** An `ssh` that records the script it was given and prints `say`. */
const fakeSsh = (dir: string, say: string) => {
  const path = join(dir, "ssh");
  writeFileSync(path, `#!/bin/sh\ncat >"${dir}/stdin"\ncat <<'SAID'\n${say}\nSAID\n`);
  chmodSync(path, 0o755);
  return path;
};

/** One POST from the local app, answered as the server answers it. */
const post = (
  hosts: RemoteHosts["Service"],
  path: string,
  body: unknown,
  options: {
    readonly remote?: RemoteAccess | undefined;
    readonly ssh?: string;
    readonly access?: DialAccess;
    readonly folders?: (id: HostId) => HostFolders;
    readonly provisionedOnly?: boolean;
  } = {},
) =>
  machineManagement(
    hosts,
    "remote" in options ? options.remote : REMOTE,
    path,
    "1.15.2",
    options.ssh,
    undefined,
    options.access,
    options.folders,
    false,
    options.provisionedOnly,
  ).pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(`http://127.0.0.1${path}`, {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1",
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(JSON.stringify(body))),
          },
          body: JSON.stringify(body),
        }),
      ),
    ),
    Effect.map((response) => HttpServerResponse.toWeb(response)),
    Effect.flatMap((response) =>
      Effect.promise(async () => {
        const text = await response.text();
        let answer: Record<string, unknown>;
        try {
          answer = JSON.parse(text) as Record<string, unknown>;
        } catch {
          answer = { text };
        }
        return { status: response.status, body: answer };
      }),
    ),
  );

/** A machine joined with the link and confirmed, as the command joins one. */
const joined = (hosts: RemoteHosts["Service"], name = "cachyos") => {
  const key = generateHostKey();
  const code = new URLSearchParams(new URL(hosts.machines.mint(ORIGIN).url).hash.slice(1)).get(
    "code",
  )!;
  hosts.machines.join(ORIGIN, { code, name, platform: "linux", publicKey: key.publicKey });
  const id = hostIdOf(key.publicKey);
  hosts.machines.confirm(id);
  return { id, fingerprint: fingerprintOf(key.publicKey) };
};

/** Stands in for the machine's host: what it was asked, and its answers. */
const fakeFolders =
  (asked: Array<string>) =>
  (id: HostId): HostFolders => ({
    browse: (input, limit) =>
      Effect.sync(() => void asked.push(`${id} browse ${input} ${limit}`)).pipe(
        Effect.as({ path: "/home/dev", entries: [], truncated: false }),
      ),
    check: (path): Effect.Effect<HostFolderChecked, NotFound | InvalidState> => {
      asked.push(`${id} check ${path}`);
      if (path === "~/.ssh")
        return Effect.fail(
          new InvalidState({ message: "Gram doesn't run a chat in /home/dev/.ssh." }),
        );
      if (path === "~/gone")
        return Effect.fail(
          new NotFound({
            entity: "project",
            id: "/home/dev/gone",
            message: "Folder not found: /home/dev/gone",
          }),
        );
      return Effect.succeed({ path: "/home/dev/scratch" });
    },
  });

describe("listing the machines", () => {
  it.effect("asks them again for the page, not for an embedder's service", () =>
    Effect.gen(function* () {
      const real = yield* RemoteHosts.make(memoryMachineStore());
      const fresh: Array<number | undefined> = [];
      const hosts: RemoteHosts["Service"] = {
        ...real,
        list: (access, freshMs) => {
          fresh.push(freshMs);
          return real.list(access, freshMs);
        },
      };
      yield* post(hosts, MACHINES_LIST_PATH, {});
      yield* post(hosts, MACHINES_LIST_PATH, {}, { provisionedOnly: true });
      expect(fresh).toEqual([SIGN_IN_FRESH_MS, UPKEEP_FRESH_MS]);
    }).pipe(Effect.scoped),
  );
});

describe("a joined machine's folders, for the local app", () => {
  it.effect("are listed and checked by the machine's host, refusals as the contract's errors", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const { id } = joined(hosts);
      const asked: Array<string> = [];
      const folders = fakeFolders(asked);
      const listed = yield* post(
        hosts,
        MACHINES_FOLDERS_BROWSE_PATH,
        { id, path: "~/" },
        { folders },
      );
      expect(listed).toEqual({
        status: 200,
        body: { path: "/home/dev", entries: [], truncated: false },
      });
      const checked = yield* post(
        hosts,
        MACHINES_FOLDERS_CHECK_PATH,
        { id, path: "~/scratch" },
        { folders },
      );
      expect(checked).toEqual({ status: 200, body: { path: "/home/dev/scratch" } });
      expect(
        yield* post(hosts, MACHINES_FOLDERS_CHECK_PATH, { id, path: "~/.ssh" }, { folders }),
      ).toEqual({
        status: 422,
        body: { _tag: "InvalidState", message: "Gram doesn't run a chat in /home/dev/.ssh." },
      });
      expect(
        yield* post(hosts, MACHINES_FOLDERS_CHECK_PATH, { id, path: "~/gone" }, { folders }),
      ).toEqual({
        status: 404,
        body: {
          _tag: "NotFound",
          entity: "project",
          id: "/home/dev/gone",
          message: "Folder not found: /home/dev/gone",
        },
      });
      expect(asked).toEqual([
        `${id} browse ~/ 500`,
        `${id} check ~/scratch`,
        `${id} check ~/.ssh`,
        `${id} check ~/gone`,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("answer nothing for a machine that isn't joined and confirmed", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const asked: Array<string> = [];
      const folders = fakeFolders(asked);
      const unknown = yield* post(
        hosts,
        MACHINES_FOLDERS_BROWSE_PATH,
        { id: "m-ffffffffffffffffffffffff", path: "~/" },
        { folders },
      );
      expect(unknown.status).toBe(404);
      const { id } = joined(hosts);
      expect((yield* post(hosts, MACHINES_FOLDERS_BROWSE_PATH, { id, path: "~/" })).status).toBe(
        404,
      );
      expect((yield* post(hosts, MACHINES_FOLDERS_CHECK_PATH, { id }, { folders })).status).toBe(
        400,
      );
      expect(asked).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

const names = (body: unknown) =>
  (body as { machines: ReadonlyArray<{ name: string }> }).machines.map((each) => each.name);

describe("Settings → Machines", () => {
  it.effect("lists this Gram's release and protocol, and the command that updates a machine", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      joined(hosts);
      const on = yield* post(hosts, MACHINES_LIST_PATH, {});
      expect(on.body).toMatchObject({
        protocol: HOST_PROTOCOL_VERSION,
        release: "1.15.2",
        updateCommand: `curl -fsSL '${ORIGIN}/host/install' | sh`,
        machines: [{ name: "cachyos", offline: { kind: "never" } }],
      });
      const off = yield* post(hosts, MACHINES_LIST_PATH, {}, { remote: undefined });
      expect(off.body).not.toHaveProperty("updateCommand");
      expect(off.body).toMatchObject({ machines: [{ offline: { kind: "tailscale-off" } }] });
      // Switched on, but Tailscale is stopped here, so the listing says that instead.
      const down = yield* post(
        hosts,
        MACHINES_LIST_PATH,
        {},
        { remote: undefined, access: "stopped" },
      );
      expect(down.body).toMatchObject({
        machines: [{ offline: { kind: "tailscale-down", cause: "stopped" } }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("leaves out a hosted machine set aside, and lists it again once it is taken back", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const provisioned = hosts.machines.provision({
        name: "worker-0123456789",
        publicKey: generateHostKey().publicKey,
        platform: "linux",
        onDemand: "worker",
        via: "https://hosted.example.test",
        viaAccount: "account-ada-0123456789",
      });
      if (provisioned.kind !== "provisioned") throw new Error(provisioned.message);
      const id = provisioned.machine.id;
      hosts.machines.setAside(id, 1);
      expect(names((yield* post(hosts, MACHINES_LIST_PATH, {})).body)).toEqual([]);
      hosts.machines.setAside(id, undefined);
      expect(names((yield* post(hosts, MACHINES_LIST_PATH, {})).body)).toEqual([
        "worker-0123456789",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "puts a provisioned host away when asked to keep it, unless a thread waits for it",
    () =>
      Effect.gen(function* () {
        const hosts = yield* RemoteHosts.make(memoryMachineStore());
        const provisioned = hosts.machines.provision({
          name: "sandbox",
          publicKey: generateHostKey().publicKey,
          platform: "linux",
          onDemand: "thread",
          owner: "run/1",
        });
        if (provisioned.kind !== "provisioned") throw new Error(provisioned.message);
        const { id } = provisioned.machine;
        const keep = post(hosts, MACHINES_REMOVE_PATH, { id, keep: true });

        const refused = yield* hosts.stops.wanting(id, keep);
        expect(refused.status).toBe(409);
        expect(hosts.machines.get(id)).toBeDefined();

        // What its last stop kept of the thread's folder stays with it.
        const thread = ThreadId.make("t-one");
        hosts.stops.keep(id, thread, "/work", { commit: "c1", caughtUp: true });
        const kept = yield* keep;
        expect(kept.status).toBe(200);
        expect(names(kept.body)).toEqual([]);
        expect(hosts.machines.awayOf(id)).toMatchObject({ owner: "run/1" });
        expect((yield* post(hosts, MACHINES_LIST_PATH, { putAway: true })).body).toMatchObject({
          machines: [],
          putAway: [{ id, name: "sandbox" }],
        });
        expect((yield* post(hosts, MACHINES_LIST_PATH, {})).body).not.toHaveProperty("putAway");
        expect(hosts.stops.keptOf(id, thread, "/work")).toMatchObject({ commit: "c1" });
        expect((yield* keep).status).toBe(200);

        // Removed for good, nothing is kept of it.
        expect((yield* post(hosts, MACHINES_REMOVE_PATH, { id })).status).toBe(200);
        expect(hosts.machines.awayOf(id)).toBeUndefined();
        expect(hosts.stops.keptOf(id, thread, "/work")).toBeUndefined();
        expect((yield* keep).status).toBe(404);
      }).pipe(Effect.scoped),
  );

  it.effect("never puts a person's own machine away", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const { id } = joined(hosts);
      expect((yield* post(hosts, MACHINES_REMOVE_PATH, { id, keep: true })).status).toBe(400);
      expect(hosts.machines.get(id)).toBeDefined();
    }).pipe(Effect.scoped),
  );

  it.effect("leaves out a worker's machine offline more than a day, and keeps its record", () =>
    Effect.gen(function* () {
      const HOUR = 60 * 60_000;
      let clock = 1_000_000_000_000;
      const hosts = yield* RemoteHosts.make(memoryMachineStore(), () => clock);
      const worker = (name: string) => {
        const provisioned = hosts.machines.provision({
          name,
          publicKey: generateHostKey().publicKey,
          platform: "linux",
          onDemand: "worker",
          via: "https://hosted.example.test",
          viaAccount: "account-ada-0123456789",
        });
        if (provisioned.kind !== "provisioned") throw new Error(provisioned.message);
        return provisioned.machine.id;
      };
      joined(hosts);
      worker("worker-aaaaaaaaaa");
      clock += 24 * HOUR;
      const recent = worker("worker-bbbbbbbbbb");
      clock += HOUR;
      // 25 hours offline: left out; an hour: listed; a machine a person joined: always listed.
      expect(names((yield* post(hosts, MACHINES_LIST_PATH, {})).body).toSorted()).toEqual(
        ["cachyos", "worker-bbbbbbbbbb"].toSorted(),
      );
      // Its record stays, so it can dial in and be listed again.
      expect(hosts.list().map((machine) => machine.name)).toContain("worker-aaaaaaaaaa");
      expect(hosts.list().find((machine) => machine.name === "worker-aaaaaaaaaa")).toMatchObject({
        offlineFor: 25 * HOUR,
      });
      // Its provider saying it stopped since an hour ago counts too.
      clock += 24 * HOUR;
      hosts.providerSaid?.(recent, { phase: "stopped", since: clock - HOUR, at: clock });
      expect(names((yield* post(hosts, MACHINES_LIST_PATH, {})).body).toSorted()).toEqual(
        ["cachyos", "worker-bbbbbbbbbb"].toSorted(),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("updates a machine over SSH only where Gram added it, and only that machine", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const box = joined(hosts);
      const other = joined(hosts, "tower");

      // Joined by the command: Gram has nowhere to SSH to.
      const command = yield* post(hosts, MACHINES_UPDATE_PATH, { id: box.id });
      expect(command).toMatchObject({ status: 409, body: { reason: "not-ssh" } });
      expect((yield* post(hosts, MACHINES_UPDATE_PATH, { id: "m-nope" })).status).toBe(404);

      // Added over SSH again: its service moved, and the fingerprint it printed says which it was.
      const rejoin = yield* post(
        hosts,
        MACHINES_SSH_JOIN_PATH,
        { target: "me@cachyos" },
        { ssh: fakeSsh(dir, `${MOVED}\nFingerprint: ${box.fingerprint}`) },
      );
      expect(rejoin).toMatchObject({ status: 200, body: { joined: "rejoined" } });
      expect(hosts.machines.get(box.id)).toMatchObject({ sshTarget: "me@cachyos" });
      expect(hosts.machines.get(other.id)).not.toHaveProperty("sshTarget");

      // The update reruns the installer there, which only moves a joined machine's service.
      const updated = yield* post(
        hosts,
        MACHINES_UPDATE_PATH,
        { id: box.id },
        { ssh: fakeSsh(dir, `${MOVED}\nFingerprint: ${box.fingerprint}`) },
      );
      expect(updated).toMatchObject({ status: 200, body: { machines: expect.any(Array) } });
      const script = readFileSync(join(dir, "stdin"), "utf8");
      expect(script).toContain("UPDATE='1'");
      expect(script).toContain("LINK=''");
      expect(script).toContain("VERSION='1.15.2'");

      // Another machine answered at that address: nothing is taken for done.
      const elsewhere = yield* post(
        hosts,
        MACHINES_UPDATE_PATH,
        { id: box.id },
        { ssh: fakeSsh(dir, `${MOVED}\nFingerprint: ${other.fingerprint}`) },
      );
      expect(elsewhere.status).toBe(409);
      expect(String(elsewhere.body["message"])).toContain("didn't print cachyos's fingerprint");

      // Access over Tailscale off: no update.
      const off = yield* post(hosts, MACHINES_UPDATE_PATH, { id: box.id }, { remote: undefined });
      expect(off).toMatchObject({ status: 409, body: { reason: "tailscale-off" } });
    }).pipe(Effect.scoped),
  );

  it.effect("lets a machine's refused disk back in as that machine, from this side", () =>
    Effect.gen(function* () {
      const hosts = yield* RemoteHosts.make(memoryMachineStore());
      const { id } = joined(hosts);
      const machine = HostId.make(id);
      hosts.stops.arrive(machine, { diskId: "disk-aaaaaaaa", bootId: "boot-a" });
      hosts.stops.arrive(machine, { diskId: "disk-bbbbbbbb", bootId: "boot-b" });
      // Nothing refused yet: nothing to let in.
      expect((yield* post(hosts, MACHINES_READMIT_PATH, { id })).status).toBe(409);
      expect((yield* post(hosts, MACHINES_READMIT_PATH, { id: "m-nope" })).status).toBe(404);
      // The old disk's host dials in and is refused; a person lets it back without its shell.
      expect(hosts.stops.arrive(machine, { diskId: "disk-aaaaaaaa", bootId: "boot-c" }).kind).toBe(
        "fenced",
      );
      expect(yield* post(hosts, MACHINES_READMIT_PATH, { id })).toEqual({
        status: 200,
        body: { disk: "disk-aaaaaaaa" },
      });
      // Its next dial comes in as the same machine, owing a resume that checks its folders.
      expect(hosts.stops.arrive(machine, { diskId: "disk-aaaaaaaa", bootId: "boot-c" }).kind).toBe(
        "replaced",
      );
      expect(hosts.stops.onOtherDisk(machine)).toBe(true);
    }).pipe(Effect.scoped),
  );
});
