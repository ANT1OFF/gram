// Only a folder a move brought to this computer is trusted by `thread.trustFolder`: a fork's pull
// request head, untrusted without any move, and a folder on another machine stay as they are.
import { describe, expect, it } from "vitest";
import { HostId } from "./ids.ts";
import { arrivedUntrusted, withArrivedTrusted } from "./session-carry.ts";

const moved = {
  from: "worker-1",
  fromHost: HostId.make("m-worker-1"),
  fromPath: "/w/feat",
  to: "this computer",
  at: 1,
  session: "carried" as const,
  arrived: ["/repo/.worktrees/feat", "/other/.worktrees/feat"],
};
const here = { kind: "worktree", path: "/repo/.worktrees/feat", untrusted: true } as const;

describe("trusting a folder a move brought here", () => {
  it("lifts the mark from its folders here, and from nothing else", () => {
    const thread = {
      relocated: moved,
      checkout: here,
      extraCheckouts: [
        { kind: "worktree", path: "/other/.worktrees/feat", untrusted: true },
        { kind: "worktree", path: "/m/x", untrusted: true, hostId: HostId.make("m-2") },
      ],
    } as const;
    expect(arrivedUntrusted(thread)).toBe(true);
    const trusted = withArrivedTrusted(thread);
    expect(trusted.checkout).toEqual({
      kind: "worktree",
      path: "/repo/.worktrees/feat",
      untrusted: false,
    });
    expect(trusted.extraCheckouts?.[0]).toHaveProperty("untrusted", false);
    expect(trusted.extraCheckouts?.[1]).toHaveProperty("untrusted", true);
    expect(arrivedUntrusted(trusted)).toBe(false);
  });

  it("never lifts a fork's pull request head, or a folder on another machine", () => {
    // A fork's head the thread was put in after its move: untrusted, here, but no move made it.
    const later = { relocated: moved, checkout: { ...here, path: "/repo/.worktrees/fork-pr" } };
    expect(arrivedUntrusted(later)).toBe(false);
    expect(withArrivedTrusted(later)).toBe(later);
    const fork = { checkout: here };
    expect(arrivedUntrusted(fork)).toBe(false);
    expect(withArrivedTrusted(fork)).toBe(fork);
    const elsewhere = { relocated: moved, checkout: { ...here, hostId: HostId.make("m-2") } };
    expect(withArrivedTrusted(elsewhere)).toBe(elsewhere);
  });
});
