import { describe, expect, it } from "@effect/vitest";
import {
  explainOwnershipBlocker,
  openedBy,
  OWNERSHIP_BLOCKERS,
  ownershipFix,
  ownershipRefusalText,
  prHostOf,
  remoteNamesRepo,
  remoteRepoOf,
} from "./worker-pr.ts";

describe("ownership blockers", () => {
  it("explains every blocker with a fix, and a PR another account opened by its author", () => {
    for (const blocker of Object.values(OWNERSHIP_BLOCKERS))
      expect(explainOwnershipBlocker(blocker).fix).toMatch(/\.$/);
    // A blocker spelled like an inherited key is explained as any unknown one, never by the key.
    for (const inherited of ["constructor", "__proto__", "toString", "hasOwnProperty"])
      expect(explainOwnershipBlocker(inherited)).toEqual({
        reason: inherited,
        fix: "Retry the ownership check; ask your orchestrator if it persists.",
        orchestratorFix: "Retry the ownership check; leave it to the user if it persists.",
      });
    expect(explainOwnershipBlocker("it is merged").reason).toBe("it is merged, not open");
    const other = explainOwnershipBlocker(openedBy("collaborator"));
    expect(other.reason).toContain("opened by collaborator");
    expect(other.unblocks).toBeUndefined();
  });

  it("tells the orchestrator its own fix, and says when the fix unblocks full auto", () => {
    const blocker = OWNERSHIP_BLOCKERS.fork;
    const { fix, orchestratorFix } = explainOwnershipBlocker(blocker);
    expect(ownershipFix(blocker, "worker")).toBe(`${fix} Gram can then merge it without asking.`);
    expect(ownershipFix(blocker, "orchestrator", "run it")).toBe(
      `${orchestratorFix} Gram can then run it without asking.`,
    );
    expect(ownershipFix(openedBy("collaborator"), "worker")).not.toContain("without asking");
    // An orchestrator has no orchestrator of its own to ask.
    for (const each of [...Object.values(OWNERSHIP_BLOCKERS), "unknown"])
      expect(ownershipFix(each, "orchestrator"), each).not.toContain("your orchestrator");
  });

  it("gives every ownership doubt repair guidance at full, with no approval escape", () => {
    for (const blocker of [...Object.values(OWNERSHIP_BLOCKERS), openedBy("collaborator")])
      for (const audience of ["worker", "orchestrator"] as const) {
        const refusal = ownershipRefusalText(blocker, audience, "merge_when_ready");
        expect(refusal).toContain(explainOwnershipBlocker(blocker).reason);
        expect(refusal).toContain("Then call merge_when_ready again so Gram verifies ownership");
        expect(refusal).toContain("The call was refused; the user wasn't asked.");
        expect(refusal).not.toMatch(/has to approve|user has to add|user's approval/);
      }
  });
});

/** The repository `remoteRepoOf` reads, as `owner/name`. */
const named = (url: string) => {
  const repo = remoteRepoOf(url);
  return repo === undefined ? undefined : `${repo.owner}/${repo.name}`;
};

/** Every way the property test spells a remote of `path` on `host`. */
const forms = (host: string, path: string) => [
  `https://${host}/${path}`,
  `https://${host}:443/${path}`,
  `https://${host}:8443/${path}`,
  `https://user@${host}/${path}`,
  `ssh://git@${host}/${path}`,
  `ssh://git@${host}:22/${path}`,
  `ssh://git@${host}:443/${path}`,
  `ssh://git@${host}:2222/${path}`,
  `git@${host}:${path}`,
  `https://${host}/prefix/${path}`,
];

/** Whether `owner/name` spells the property test's repository, acme/app. */
const isTarget = (owner: string, name: string) =>
  owner.toLowerCase() === "acme" && name.toLowerCase() === "app";

describe("remoteRepoOf", () => {
  it("reads a plain remote's repository, dropping one .git suffix in any case", () => {
    for (const url of [
      "https://github.com/acme/app",
      "https://github.com/acme/app.git",
      "https://github.com/acme/app.GIT",
      "https://github.com/acme/app.Git",
      "https://github.com/acme/app.gIt",
      "https://github.com/acme/app/",
      "https://github.com/acme/app.git/",
      "https://github.com:443/acme/app.git",
      "https://GitHub.com/acme/app.git",
      "https://user@github.com/acme/app.git",
      "ssh://git@github.com/acme/app.git",
      "ssh://git@github.com:22/acme/app.GIT",
      "ssh://git@ssh.github.com:443/acme/app.git",
      "git@github.com:acme/app.git",
      "git@github.com:acme/app.gIt",
      "github.com:acme/app",
      "https://ghe.example.test/acme/app.git",
      "ssh://git@ghe.example.test:2222/acme/app.git",
    ])
      expect(named(url), url).toBe("acme/app");
    expect(named("https://github.com/Acme-Co/my_app.v2.git")).toBe("Acme-Co/my_app.v2");
    expect(remoteRepoOf("ssh://git@ssh.github.com:443/acme/app.git")).toEqual({
      transport: "ssh",
      host: "ssh.github.com",
      port: "443",
      owner: "acme",
      name: "app",
    });
  });

  it("names no repository for an encoded, lookalike or extra-segment remote", () => {
    for (const url of [
      "https://github.com/%61cme/app.git",
      "https://github.com/acme/%61pp.git",
      "https://github.com/acme%2Fapp.git",
      "https://github.com/acme/\u0430pp.git",
      "https://github.com/acme/app\uff0egit",
      "https://github.com/prefix/acme/app.git",
      "https://github.com/123/acme/app.git",
      "https://github.com/acme/app/extra.git",
      "https://github.com/acme/app.git?x=1",
      "https://github.com/acme/app.git#x",
      "https://github.com/.acme/app.git",
      "https://github.com/acme./app.git",
      "https://github.com/acme/..",
      "https://github.com/acme/app.git.git",
      "https://github.com/acme/app.GIT.git",
      "https://github.com/acme/.git",
      "https://github.com/acme\\app.git",
      "https://github.com/acme/ app.git",
      "https://.github.com/acme/app.git",
      "https://git_hub.com/acme/app.git",
      "file:///srv/acme/app.git",
      "/srv/acme/app.git",
      "",
    ])
      expect(remoteRepoOf(url), url).toBeUndefined();
  });

  it("owns a remote only on its PR's own host", () => {
    // A PR on GitHub: GitHub's own hosts and their explicit aliases, nothing that only looks so.
    for (const url of [
      "https://github.com/acme/app.git",
      "https://www.github.com/acme/app.git",
      "ssh://git@ssh.github.com:443/acme/app.git",
      "git@github.com:acme/app.git",
    ])
      expect(remoteNamesRepo(url, "acme/app", "github.com"), url).toBe(true);
    for (const url of [
      "https://github.com.evil.example/acme/app.git",
      "https://github-com.example/acme/app.git",
      "https://evil.example/acme/app.git",
      "git@github.com.evil.example:acme/app.git",
      "https://api.github.com/acme/app.git",
      "https://ghe.example.test/acme/app.git",
      "https://constructor/acme/app.git",
      "https://__proto__/acme/app.git",
    ])
      expect(remoteNamesRepo(url, "acme/app", "github.com"), url).toBe(false);
    // An Enterprise PR: its own host exactly, never GitHub's or a neighbour's.
    expect(
      remoteNamesRepo("https://ghe.example.test/acme/app.git", "acme/app", "ghe.example.test"),
    ).toBe(true);
    expect(
      remoteNamesRepo("git@GHE.example.test:acme/app.git", "acme/app", "ghe.example.test"),
    ).toBe(true);
    for (const url of [
      "https://github.com/acme/app.git",
      "git@github.com:acme/app.git",
      "https://ghe.example.test.evil.example/acme/app.git",
      "https://other-ghe.example.test/acme/app.git",
      "https://www.ghe.example.test/acme/app.git",
    ])
      expect(remoteNamesRepo(url, "acme/app", "ghe.example.test"), url).toBe(false);
    // The right host, the wrong repository.
    expect(remoteNamesRepo("https://github.com/acme/other.git", "acme/app", "github.com")).toBe(
      false,
    );
  });

  it("reads the host a PR's URL is on", () => {
    expect(prHostOf("https://github.com/acme/app/pull/12")).toBe("github.com");
    expect(prHostOf("https://GHE.example.test/acme/app/pull/12")).toBe("ghe.example.test");
    expect(prHostOf("https://ghe.example.test:8443/acme/app/pull/12")).toBe("ghe.example.test");
    for (const url of [
      "",
      "http://github.com/acme/app/pull/12",
      "https://.github.com/x",
      "github.com/acme/app/pull/1",
      "https://git\u0068ub.com\u2024/x",
    ])
      expect(prHostOf(url), url).toBeUndefined();
  });

  it("takes a remote for a GitHub PR's repository only on GitHub's own hosts", () => {
    const hosts = [
      "github.com",
      "GitHub.com",
      "www.github.com",
      "ssh.github.com",
      "ghe.example.test",
      "constructor",
      "__proto__",
    ];
    const owners = ["acme", "ACME", "Acme", "%61cme", "\u0430cme", ".acme", "elsewhere"];
    const names = ["app", "App", "APP", "%61pp", "\u0430pp", "other", "app.v2"];
    const suffixes = [
      "",
      ".git",
      ".GIT",
      ".Git",
      ".gIt",
      "/",
      ".git/",
      ".GIT/",
      ".git.git",
      "/extra",
    ];
    let checked = 0;
    for (const host of hosts)
      for (const owner of owners)
        for (const name of names)
          for (const suffix of suffixes)
            for (const url of forms(host, `${owner}/${name}${suffix}`)) {
              checked++;
              const owns = remoteNamesRepo(url, "acme/app", "github.com");
              if (owns) {
                const read = remoteRepoOf(url)!;
                expect(["github.com", "www.github.com", "ssh.github.com"]).toContain(read.host);
                expect(isTarget(read.owner, read.name), url).toBe(true);
              }
            }
    expect(checked).toBe(hosts.length * owners.length * names.length * suffixes.length * 10);
  });
});
