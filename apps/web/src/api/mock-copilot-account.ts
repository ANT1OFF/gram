import {
  CopilotSignInRefused,
  type CopilotAccount,
  type CopilotSignInPhase,
} from "@gram/contracts";

import { createChannel, type Channel } from "./channel";

const CREDENTIAL_FILE = "/mock/data/copilot-owned-home/config.json";
const CODE_SECONDS = 900;

/**
 * Copilot's sign-in for the mock: no runtime, no network. Signing in shows a code, then asks to
 * keep the sign-in in a file; specs step it on with `codeEntered()`.
 */
export class MockCopilotAccount {
  #account: CopilotAccount = {
    phase: { state: "signedOut" },
    runtime: "download",
    credentialFile: CREDENTIAL_FILE,
    deviceIdFile: "/mock/home/Library/Application Support/Microsoft/DeveloperTools/deviceid",
    userCacheFile: "/mock/home/Library/Caches/copilot/copilot-user-cache.json",
  };
  readonly #watchers = new Set<Channel<CopilotAccount>>();

  #set(phase: CopilotSignInPhase, error?: string) {
    const { error: _error, ...rest } = this.#account;
    this.#account = { ...rest, phase, ...(error === undefined ? {} : { error }) };
    for (const watcher of this.#watchers) watcher.push(this.#account);
  }

  #refuse(reason: CopilotSignInRefused["reason"], message: string): never {
    throw new CopilotSignInRefused({ reason, message });
  }

  async get(): Promise<CopilotAccount> {
    return this.#account;
  }

  watch(signal: AbortSignal): AsyncIterable<CopilotAccount> {
    const channel = createChannel<CopilotAccount>(signal, () => this.#watchers.delete(channel));
    this.#watchers.add(channel);
    channel.push(this.#account);
    return channel;
  }

  async signIn(download: boolean): Promise<CopilotAccount> {
    const { phase, runtime } = this.#account;
    if (phase.state !== "signedOut")
      this.#refuse("busy", "Copilot's sign-in is already under way.");
    if (runtime === "download" && !download)
      this.#refuse("needs-download", "Copilot's runtime has to be downloaded first.");
    this.#account = { ...this.#account, runtime: "ready" };
    this.#set({
      state: "code",
      userCode: "MOCK-1234",
      verificationUri: "https://github.com/login/device",
      expiresAt: Date.now() + CODE_SECONDS * 1000,
    });
    return this.#account;
  }

  /** The person entered the code on github.com: the runtime asks about the file next. */
  codeEntered(): void {
    if (this.#account.phase.state === "code") this.#set({ state: "consent" });
  }

  async consent(allow: boolean): Promise<CopilotAccount> {
    if (this.#account.phase.state !== "consent")
      this.#refuse("not-asked", "Copilot isn't asking about keeping the sign-in.");
    if (allow) this.#set({ state: "signedIn", login: "mock-octocat", at: Date.now() });
    else
      this.#set(
        { state: "signedOut" },
        "Copilot keeps its sign-in in Gram only in a file, so without your yes it wasn't kept.",
      );
    return this.#account;
  }

  async cancel(): Promise<CopilotAccount> {
    if (this.#account.phase.state !== "signedIn") this.#set({ state: "signedOut" });
    return this.#account;
  }

  async signOut(): Promise<CopilotAccount> {
    this.#set({ state: "signedOut" });
    return this.#account;
  }
}
