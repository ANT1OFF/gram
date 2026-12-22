import { describe, expect, it } from "vitest";

import { hostedChoice, pickOf } from "./companion-hosted";
import { setupPick } from "./companion-setup";

const target = {
  origin: "https://hosted.example.com",
  server: "Example",
  workspaceId: "hw-1",
  workspace: "Acme",
  organisation: "Acme Inc",
};
const local = { workspaces: [], viewed: undefined };

describe("what companion setup opens on", () => {
  it("offers a companion the person already has first, but never over the one they linked", () => {
    const none = { workspaceId: undefined, hosted: undefined };
    expect(setupPick(local, [target], none)).toBe(hostedChoice(target));
    expect(setupPick(local, [], none)).toBe("new");
    expect(setupPick(local, [target], { ...none, workspaceId: "ws-1" })).toBe("new");
    expect(setupPick(local, [], { ...none, hosted: pickOf(target) })).toBe(hostedChoice(target));
  });
});
