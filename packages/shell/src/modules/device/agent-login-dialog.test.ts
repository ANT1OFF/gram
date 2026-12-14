// The dialog before an agent's login leaves this computer names the server by its host, the
// account there and the Google account the login is for, and defaults to Cancel.

import { describe, expect, it } from "vitest";
import { agentLoginDialog } from "./agent-login-dialog.ts";

const facts = {
  server: "Example",
  host: "hosted.example",
  organisation: "Acme",
  email: "someone@example.com",
};

describe("the dialog before an agent's login is sent", () => {
  it("names the host, the account there and the Google account, and defaults to Cancel", () => {
    const shown = agentLoginDialog(facts, "darwin");
    expect(shown.message).toBe("Send your Antigravity login to hosted.example?");
    expect(shown.detail).toContain(
      "Google account: someone@example.com, the one agy is signed in to on this Mac.",
    );
    expect(shown.detail).toContain("Account there: yours, in Acme, at hosted.example.");
    expect(shown.detail).toContain("The server names itself: Example");
    expect(shown.detail).toContain("remove Antigravity's access at Google");
    expect(shown.buttons).toEqual(["Send login", "Cancel"]);
    expect(shown.defaultId).toBe(1);
    expect(shown.cancelId).toBe(1);
  });

  it("says when the login names no account, and shows a server's hidden codes as codes", () => {
    const { email: _email, ...unnamed } = facts;
    expect(agentLoginDialog(unnamed, "linux").detail).toContain(
      "the one agy is signed in to on this computer (its login doesn't name it)",
    );
    const sly = agentLoginDialog({ ...facts, organisation: "Acme‮\nGoogle" }, "win32");
    expect(sly.detail).not.toContain("‮");
    expect(sly.detail).toContain("characters you can't see");
  });
});
