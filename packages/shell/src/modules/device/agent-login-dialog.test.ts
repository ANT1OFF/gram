// The dialog before an agent's login leaves this computer names the server by its host, the
// account there and the Google account the login is for, and defaults to Cancel.

import { describe, expect, it } from "vitest";
import { agentLoginDialog } from "./agent-login-dialog.ts";

const facts = {
  server: "Example",
  host: "hosted.example",
  organisation: "Acme",
  email: "someone@example.com",
  person: { name: "Ada Lovelace", email: "ada@acme.example" },
};

describe("the dialog before an agent's login is sent", () => {
  it("names the host, the account there and the Google account, and defaults to Cancel", () => {
    const shown = agentLoginDialog(facts, "darwin");
    expect(shown.message).toBe("Send your Antigravity login to hosted.example?");
    expect(shown.detail).toContain(
      "Google account: someone@example.com, the one agy is signed in to on this Mac.",
    );
    expect(shown.detail).toContain(
      "Account there: Ada Lovelace (ada@acme.example), in Acme, at hosted.example.",
    );
    expect(shown.detail).toContain("If that isn't you, choose Cancel");
    expect(shown.detail).toContain("The server names itself: Example");
    expect(shown.detail).toContain("remove Antigravity's access at Google");
    expect(shown.buttons).toEqual(["Send login", "Cancel"]);
    expect(shown.defaultId).toBe(1);
    expect(shown.cancelId).toBe(1);
  });

  it("shows a server's hidden codes as codes", () => {
    const sly = agentLoginDialog({ ...facts, organisation: "Acme‮\nGoogle" }, "win32");
    expect(sly.detail).not.toContain("‮");
    expect(sly.detail).toContain("characters you can't see");
  });

  it("tells two people in one organisation apart, and shows a name the server gave without an address", () => {
    const ada = agentLoginDialog(facts, "darwin").detail;
    const grace = agentLoginDialog(
      { ...facts, person: { name: "Grace Hopper", email: "grace@acme.example" } },
      "darwin",
    ).detail;
    expect(ada).not.toBe(grace);
    expect(grace).toContain("Account there: Grace Hopper (grace@acme.example), in Acme");
    expect(
      agentLoginDialog({ ...facts, person: { name: "Ada Lovelace" } }, "linux").detail,
    ).toContain("Account there: Ada Lovelace, in Acme, at hosted.example.");
    const sly = agentLoginDialog({ ...facts, person: { name: "Ada\u202e\nGrace" } }, "linux");
    expect(sly.detail).not.toContain("\u202e");
    expect(sly.detail).toContain("characters you can't see");
  });

  it("sets right-to-left words apart, so they can't reorder the dialog's own words", () => {
    const shown = agentLoginDialog(
      { ...facts, organisation: "\u05d0\u05d1\u05d2", person: { name: "\u0627\u0628" } },
      "linux",
    );
    expect(shown.detail).toContain(
      "Account there: \u2068\u0627\u0628\u2069, in \u2068\u05d0\u05d1\u05d2\u2069, at hosted.example.",
    );
  });
});
