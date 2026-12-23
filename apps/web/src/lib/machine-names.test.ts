import { describe, expect, it } from "vitest";

import { friendlyName, isMachineId, namedMachines, readableNames } from "./machine-names";

const ID = "host_7k2m9q4xvb1dhr8cz0ne";
const all = () => true;

describe("names for hosted machines", () => {
  it("gives an id the same two words every time", () => {
    expect(friendlyName(ID)).toBe(friendlyName(ID));
    expect(friendlyName(ID)).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(friendlyName("host_e1jtnksyqx8xvmss94gs")).not.toBe(friendlyName(ID));
  });

  it("tells an id from a name someone chose", () => {
    for (const id of [ID, "worker-0a1b2c3d4e", "box_abcdefghjkmnpqrstvwx"])
      expect(isMachineId(id), id).toBe(true);
    for (const name of [
      "atlas",
      "Johans-MacBook",
      "build-server2",
      "runner-productionbox",
      "worker-archive",
      "ip-10-0-1-23",
      "My sandbox",
    ])
      expect(isMachineId(name), name).toBe(false);
  });

  it("renames hosted ids only, keeping each id beside its name", () => {
    const [hosted, chosen, joined] = namedMachines(
      [
        { name: ID, hosted: true },
        { name: "build box", hosted: true },
        { name: "host_abc123def456", hosted: false },
      ],
      (machine) => machine.hosted,
    );
    expect(hosted).toMatchObject({ name: friendlyName(ID), machineId: ID });
    expect(chosen).toEqual({ name: "build box", hosted: true });
    expect(joined).toEqual({ name: "host_abc123def456", hosted: false });
  });

  it("tells apart two machines that would share a name", () => {
    const clash = (() => {
      const seen = new Map<string, string>();
      for (let n = 0; ; n++) {
        const id = `host_0000000000${n}`;
        const name = friendlyName(id);
        const other = seen.get(name);
        if (other !== undefined) return [other, id] as const;
        seen.set(name, id);
      }
    })();
    const named = namedMachines(
      clash.map((name) => ({ name })),
      all,
    );
    expect(named.map((each) => each.name)).toEqual(
      clash.map((id) => `${friendlyName(id)} (${id.slice(-3)})`),
    );
    const [mine, theirs] = namedMachines([{ name: ID }, { name: friendlyName(ID) }], all);
    expect(mine?.name).toBe(`${friendlyName(ID)} (0ne)`);
    expect(theirs?.name).toBe(friendlyName(ID));
  });

  it("says each id in a sentence by its name", () => {
    expect(readableNames(`The machine ${ID} didn't join, unlike atlas.`)).toBe(
      `The machine ${friendlyName(ID)} didn't join, unlike atlas.`,
    );
  });
});
