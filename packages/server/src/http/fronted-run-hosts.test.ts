// Whose a thread on a host started for a run is, over a whole server behind a fronting proxy: only
// the person the run is for reaches it, whether its host is listed or put away.
import { afterAll, describe, expect, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { removeDir } from "../git/test-repo.ts";
import { mayReach, NOT_YOUR_MACHINE, ownersOf, RoutedFor, sameOwner } from "../host/ownership.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { generateHostKey } from "../host/machine-keys.ts";
import {
  dataDirs,
  type GramClient,
  server,
  info,
  as,
  refusal,
  placedOn,
  tried,
  OWNERLESS_HOST,
  seedOwnerlessHost,
  ada,
  grace,
} from "./fronted-sign-in.testing.ts";

describe("a run's host behind a fronting proxy", () => {
  afterAll(() => {
    for (const dir of dataDirs) removeDir(dir);
  });

  layer(server(true, undefined, true, seedOwnerlessHost), { excludeTestServices: true })(
    "with hosts started for runs",
    (it) => {
      // An on-demand host registered before owners were required, with none: it was open to every
      // member, so anyone could take over the run on it. Now it is the server's own alone.
      it.effect("refuses every member's changes to a thread on an ownerless on-demand host", () =>
        Effect.gen(function* () {
          const { port } = yield* info;
          const threadId = yield* placedOn(port, OWNERLESS_HOST);
          for (const person of [ada, grace])
            expect(
              Object.values(yield* tried(yield* as(port, person), threadId, OWNERLESS_HOST)),
            ).toEqual(Array(5).fill(expect.stringContaining(NOT_YOUR_MACHINE)));
          // What the workspace shows of it is still a read.
          const adaClient = yield* as(port, ada);
          expect(yield* refusal(adaClient["thread.listWaits"]({ threadId }))).toBe(
            "the call went through",
          );
        }),
      );

      it.effect("provisions no on-demand host without an owner", () =>
        Effect.gen(function* () {
          const remote = Option.getOrThrow(yield* Effect.serviceOption(RemoteHosts));
          const ask = {
            name: "run-box",
            platform: "linux",
            publicKey: generateHostKey().publicKey,
          };
          expect(remote.machines.provision({ ...ask, onDemand: "thread" })).toMatchObject({
            kind: "refused",
            status: 400,
          });
          expect(
            remote.machines.provision({ ...ask, onDemand: "thread", person: grace.sub }),
          ).toMatchObject({ kind: "refused", status: 400 });
        }),
      );

      // A host for a run that acts for Grace: owned by the run, reached by her alone.
      it.effect("keeps a run's host to the person it is for, and links it to nothing of hers", () =>
        Effect.gen(function* () {
          const { port } = yield* info;
          const remote = Option.getOrThrow(yield* Effect.serviceOption(RemoteHosts));
          const provisioned = remote.machines.provision({
            name: "run-of-grace",
            platform: "linux",
            publicKey: generateHostKey().publicKey,
            owner: "run/of-grace",
            person: grace.sub,
            onDemand: "thread",
          });
          if (provisioned.kind !== "provisioned") throw new Error("not provisioned");
          const hostId = provisioned.machine.id;
          const threadId = yield* placedOn(port, hostId);
          expect(Object.values(yield* tried(yield* as(port, ada), threadId, hostId))).toEqual(
            Array(5).fill(expect.stringContaining(NOT_YOUR_MACHINE)),
          );
          // Grace gets past the owner's check: the machine is just not online here.
          const hers = yield* tried(yield* as(port, grace), threadId, hostId);
          for (const told of Object.values(hers)) expect(told).not.toContain(NOT_YOUR_MACHINE);
          // Its agents act as the run, never as Grace: her own machine is another owner's.
          const own = remote.machines.provision({
            name: "grace-own",
            platform: "linux",
            publicKey: generateHostKey().publicKey,
            owner: grace.sub,
            onDemand: "personal",
          });
          if (own.kind !== "provisioned") throw new Error("not provisioned");
          const ownerOf = ownersOf(remote.machines);
          expect(sameOwner(ownerOf, { hostId }, { hostId: own.machine.id })).toBe(false);
          expect(
            yield* mayReach(ownerOf, own.machine.id).pipe(
              Effect.provideService(RoutedFor, { person: ownerOf(hostId) }),
            ),
          ).toBe(false);
        }),
      );

      // With every owned host put away, none listed has an owner: the guard still asks whose.
      it.effect("keeps a thread to its person while every host is put away", () =>
        Effect.gen(function* () {
          const { port } = yield* info;
          const remote = Option.getOrThrow(yield* Effect.serviceOption(RemoteHosts));
          const provisioned = remote.machines.provision({
            name: "chat-of-grace",
            platform: "linux",
            publicKey: generateHostKey().publicKey,
            owner: "run/chat-of-grace",
            person: grace.sub,
            onDemand: "thread",
          });
          if (provisioned.kind !== "provisioned") throw new Error("not provisioned");
          const hostId = provisioned.machine.id;
          const threadId = yield* placedOn(port, hostId);
          for (const machine of remote.machines.list())
            expect(remote.putAway(machine.id)).toBe(true);
          expect(remote.machines.list()).toEqual([]);

          const asked = (member: GramClient) =>
            Effect.forEach(
              [
                member["thread.promptHistory"]({ threadId }),
                member["thread.recap"]({ threadId }),
                member["thread.catchUp"]({ threadId }),
                member["thread.cancelWake"]({ threadId }),
              ] as ReadonlyArray<Effect.Effect<unknown, unknown>>,
              refusal,
            );
          const adaClient = yield* as(port, ada);
          expect(yield* asked(adaClient)).toEqual(
            Array(4).fill(expect.stringContaining(NOT_YOUR_MACHINE)),
          );
          expect(Object.values(yield* tried(adaClient, threadId, hostId))).toEqual(
            Array(5).fill(expect.stringContaining(NOT_YOUR_MACHINE)),
          );
          for (const told of yield* asked(yield* as(port, grace)))
            expect(told).not.toContain(NOT_YOUR_MACHINE);
        }),
      );
    },
  );
});
