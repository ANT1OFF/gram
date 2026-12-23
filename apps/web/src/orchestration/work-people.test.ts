import type { FeatureCard, ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { personByWorker, personName, workClashes, workPeople } from "./work-people";

// Whose work a shared workspace's list holds, and where two people's workers meet in the same files.

const id = (name: string) => name as ThreadId;

const card = (
  ...workers: ReadonlyArray<{ id: string; person?: string; overlaps?: string[] }>
): FeatureCard =>
  ({
    workers: workers.map((worker) => ({
      threadId: id(worker.id),
      title: worker.id,
      overlapsWith: (worker.overlaps ?? []).map(id),
      overlapFiles: worker.overlaps === undefined ? [] : ["host/ownership.ts"],
      ...(worker.person === undefined ? {} : { startedBy: worker.person }),
    })),
  }) as unknown as FeatureCard;

const resume = card({ id: "w-resume", person: "ada", overlaps: ["w-owners"] });
const owners = card({ id: "w-owners", person: "grace", overlaps: ["w-resume"] });
const names = {
  you: "ada",
  people: [
    { id: "ada", name: "Ada" },
    { id: "grace", name: "Grace" },
  ],
};

describe("whose work it is", () => {
  it("names each person once, you first, and nobody's work apart", () => {
    expect(workPeople([owners, resume, card({ id: "w3" })], "ada")).toEqual(["ada", "grace", ""]);
    expect(workPeople([resume], "ada")).toEqual(["ada"]);
    expect(personByWorker([owners]).get(id("w-owners"))).toBe("grace");
  });

  it("calls you You, and someone without a name Someone else", () => {
    expect(personName("ada", names)).toBe("You");
    expect(personName("grace", names)).toBe("Grace");
    expect(personName("", names, { capital: false })).toBe("someone else");
  });

  it("finds two people's workers on the same files once, yours first", () => {
    const clashes = workClashes([owners, resume], "ada");
    expect(clashes).toHaveLength(1);
    expect(clashes[0]).toMatchObject({
      a: { person: "ada", worker: "w-resume" },
      b: { person: "grace", worker: "w-owners" },
      files: ["host/ownership.ts"],
    });
    const mine = card({ id: "a", person: "ada", overlaps: ["b"] }, { id: "b", person: "ada" });
    expect(workClashes([mine], "ada")).toEqual([]);
  });
});
