// @vitest-environment happy-dom
import { NotImplemented } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import { MockCopilotAccount } from "@/api/mock-copilot-account";
import type { Api } from "@/api/types";

import { CopilotSignIn } from "./copilot-sign-in";

afterEach(cleanup);

const phase = () => screen.getByTestId("copilot-sign-in").getAttribute("data-phase");

const mount = () => {
  const copilot = new MockCopilotAccount();
  const api = {
    watchCopilotAccount: (signal: AbortSignal) => copilot.watch(signal),
    copilotSignIn: vi.fn((download: boolean) => copilot.signIn(download)),
    copilotConsent: vi.fn((allow: boolean) => copilot.consent(allow)),
    copilotCancelSignIn: () => copilot.cancel(),
    copilotSignOut: () => copilot.signOut(),
  };
  render(
    <ApiProvider api={api as unknown as Api}>
      <CopilotSignIn />
    </ApiProvider>,
  );
  return { copilot, api };
};

describe("Copilot's sign-in in Settings", () => {
  it("downloads only on the person's click, shows the code, and keeps the sign-in on their yes", async () => {
    const { copilot, api } = mount();
    await waitFor(() => expect(phase()).toBe("signedOut"));
    expect(api.copilotSignIn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download and sign in" }));
    await waitFor(() => expect(phase()).toBe("code"));
    expect(api.copilotSignIn).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("copilot-user-code").textContent).toBe("MOCK-1234");
    copilot.codeEntered();
    await waitFor(() => expect(phase()).toBe("consent"));
    expect(screen.getByText(/config\.json/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep it in that file" }));
    await waitFor(() => expect(phase()).toBe("signedIn"));
    expect(api.copilotConsent).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.getByTestId("copilot-signed-out")).toBeTruthy());
  });

  it("keeps nothing when the person won't have the sign-in in a file", async () => {
    const { copilot, api } = mount();
    await waitFor(() => expect(phase()).toBe("signedOut"));
    fireEvent.click(screen.getByRole("button", { name: "Download and sign in" }));
    await waitFor(() => expect(phase()).toBe("code"));
    copilot.codeEntered();
    await waitFor(() => expect(phase()).toBe("consent"));
    fireEvent.click(screen.getByRole("button", { name: "Don't keep it" }));
    await waitFor(() => expect(phase()).toBe("signedOut"));
    expect(api.copilotConsent).toHaveBeenCalledWith(false);
  });
});

describe("Copilot's row on a Gram server that runs no Copilot", () => {
  it("says so plainly, with no sign-in to start and no error", async () => {
    const api = {
      watchCopilotAccount: async function* () {
        yield* [];
        throw new NotImplemented({ rpc: "agentRuntime.watchCopilotAccount" });
      },
    };
    render(
      <ApiProvider api={api as unknown as Api}>
        <CopilotSignIn />
      </ApiProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("copilot-not-here")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
