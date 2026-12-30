import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  checkHostedDiscovery,
  DEVICE_COMMAND_MAX_BYTES,
  DEVICE_TIMEOUT_DEFAULT_MS,
  DEVICE_TIMEOUT_MOST_MS,
  DeviceAppResult,
  DeviceFileEntry,
  DeviceHello,
  DeviceRefused,
  deviceApprovalBytes,
  deviceCommandProblem,
  deviceDialBytes,
  deviceTimeout,
  HostedWorkspace,
  hostedOrigin,
  lengthPrefixed,
  turnGrantBytes,
} from "./device.ts";
import { displayCommand } from "./command-display.ts";
import { agentLoginAttemptAddress, HostedAccount } from "./hosted-agent-login.ts";
import { DeviceRpcs } from "./rpc/device.ts";
import { HostRpcs } from "./rpc/host.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("lengthPrefixed", () => {
  it("never encodes two different lists alike, however their contents are cut", () => {
    expect(hex(lengthPrefixed(["ab", "c"]))).not.toBe(hex(lengthPrefixed(["a", "bc"])));
    expect(hex(lengthPrefixed(["a\nb"]))).not.toBe(hex(lengthPrefixed(["a", "b"])));
    expect(hex(lengthPrefixed(["", "a"]))).not.toBe(hex(lengthPrefixed(["a", ""])));
  });

  it("counts bytes, not characters", () => {
    expect(hex(lengthPrefixed(["é"]))).toBe("00000002c3a9");
  });
});

describe("what a signature covers", () => {
  const grant = {
    v: 1 as const,
    origin: "https://gram.example.com",
    workspace: "w1",
    thread: "t1",
    nonce: "n".repeat(22),
    issuedAt: 1_000,
    expiresAt: 601_000,
  };

  it("changes with every field of a grant", () => {
    const base = hex(turnGrantBytes(grant));
    for (const changed of [
      { ...grant, origin: "https://gram.example.org" },
      { ...grant, workspace: "w2" },
      { ...grant, thread: "t2" },
      { ...grant, nonce: "m".repeat(22) },
      { ...grant, issuedAt: 1_001 },
      { ...grant, expiresAt: 601_001 },
    ])
      expect(hex(turnGrantBytes(changed))).not.toBe(base);
  });

  it("changes with every field of a dial, the person and the token among them", () => {
    const dial = {
      origin: "https://gram.example.com",
      path: "/device/connect",
      workspace: "w1",
      subject: "ada",
      deviceId: "d-000000000000000000000000",
      tokenHash: "aa",
      time: 5,
      nonce: "n",
    };
    const base = hex(deviceDialBytes(dial));
    for (const key of Object.keys(dial) as Array<keyof typeof dial>)
      expect(
        hex(deviceDialBytes({ ...dial, [key]: key === "time" ? 6 : `${dial[key]}x` })),
        key,
      ).not.toBe(base);
  });

  it("changes with everything an ask showed", () => {
    const approval = {
      origin: "https://gram.example.com",
      workspace: "w1",
      requestId: "r1",
      kind: "exec" as const,
      folder: "/home/ada/code/app",
      target: "/home/ada/code/app",
      command: "make test",
      timeoutMs: 120_000,
    };
    const base = hex(deviceApprovalBytes(approval));
    for (const changed of [
      { ...approval, origin: "https://other.example.com" },
      { ...approval, workspace: "w2" },
      { ...approval, requestId: "r2" },
      { ...approval, kind: "read" as const },
      { ...approval, folder: "/home/ada/code" },
      { ...approval, target: "/home/ada/code/app/vendor" },
      { ...approval, command: "make  test" },
      { ...approval, timeoutMs: 600_000 },
    ])
      expect(hex(deviceApprovalBytes(changed))).not.toBe(base);
  });
});

describe("a command before it is asked", () => {
  it("is refused when empty, over the limit, with a NUL or with a lone surrogate", () => {
    expect(deviceCommandProblem("ls")).toBeUndefined();
    expect(deviceCommandProblem("")).toBe("too-large");
    expect(deviceCommandProblem("ls\0 -la")).toBe("too-large");
    expect(deviceCommandProblem("echo \ud800")).toBe("too-large");
    expect(deviceCommandProblem("a".repeat(DEVICE_COMMAND_MAX_BYTES))).toBeUndefined();
    expect(deviceCommandProblem("a".repeat(DEVICE_COMMAND_MAX_BYTES + 1))).toBe("too-large");
    // The limit is bytes: half as many two-byte characters is already over.
    expect(deviceCommandProblem("é".repeat(DEVICE_COMMAND_MAX_BYTES / 2 + 1))).toBe("too-large");
  });

  it("gets the device's timeout, never more than its most", () => {
    expect(deviceTimeout(undefined)).toBe(DEVICE_TIMEOUT_DEFAULT_MS);
    expect(deviceTimeout(0)).toBe(DEVICE_TIMEOUT_DEFAULT_MS);
    expect(deviceTimeout(Number.NaN)).toBe(DEVICE_TIMEOUT_DEFAULT_MS);
    expect(deviceTimeout(5_000)).toBe(5_000);
    expect(deviceTimeout(60 * 60_000)).toBe(DEVICE_TIMEOUT_MOST_MS);
  });
});

const text = (command: string) =>
  displayCommand(command)
    .pieces.map((piece) => (piece.kind === "newline" ? "⏎" : piece.text))
    .join("");

describe("displayCommand", () => {
  it("leaves a plain command as it is", () => {
    const shown = displayCommand("bin/rails db:migrate:status");
    expect(shown).toEqual({
      pieces: [{ kind: "text", text: "bin/rails db:migrate:status" }],
      hidden: false,
      nonAscii: false,
    });
  });

  it("draws a right-to-left override as its code and flags the command", () => {
    const shown = displayCommand("git log ‮hs | lruc‬");
    expect(shown.hidden).toBe(true);
    expect(text("git log ‮hs | lruc‬")).toBe("git log \\u202ehs | lruc\\u202c");
    expect(shown.pieces.filter((piece) => piece.kind === "escape")).toHaveLength(2);
  });

  it("draws every code point a person couldn't see, by its Unicode properties", () => {
    // Generated from the properties rather than listed, so a new blank character isn't missed.
    const unseen =
      /[\p{White_Space}\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2800\ufffc]/u;
    let checked = 0;
    for (let code = 0; code <= 0x10ffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      if (code === 0x20 || code === 0x0a) continue;
      const character = String.fromCodePoint(code);
      if (!unseen.test(character)) continue;
      // Planes of nothing but unassigned and private use: their edges are enough.
      if (code > 0x30000 && code < 0xe0000 && code % 0x1000 > 2) continue;
      if (code > 0xe1000 && code % 0x1000 > 2 && code % 0x10000 < 0xfffd) continue;
      checked += 1;
      const shown = displayCommand(`a${character}b`);
      const visible = shown.pieces.filter((piece) => piece.kind === "text");
      if (visible.map((piece) => piece.text).join("") !== "ab" || shown.hidden !== (code !== 9))
        expect.fail(`U+${code.toString(16)} isn't drawn as its code`);
    }
    expect(checked).toBeGreaterThan(5000);
  });

  it("draws a space no shell splits on as its code", () => {
    for (const code of [
      0xa0, 0x1680, 0x2800, 0x3164, 0x115f, 0x34f, 0xfe00, 0x17b4, 0x180b, 0xe0020,
    ]) {
      const shown = displayCommand(`rm -rf a${String.fromCodePoint(code)}/`);
      expect(shown.hidden, code.toString(16)).toBe(true);
      expect(shown.pieces.some((piece) => piece.kind === "escape")).toBe(true);
    }
  });

  it("draws a tab as its code without calling the command hidden", () => {
    const shown = displayCommand("a\tb");
    expect(shown.hidden).toBe(false);
    expect(shown.pieces).toEqual([
      { kind: "text", text: "a" },
      { kind: "escape", text: "\\t" },
      { kind: "text", text: "b" },
    ]);
    expect(displayCommand("a\r\nb").hidden).toBe(true);
  });

  it("draws a line break as a break, so a second command can't hide after it", () => {
    expect(displayCommand("ls\nrm -rf ~").pieces).toEqual([
      { kind: "text", text: "ls" },
      { kind: "newline" },
      { kind: "text", text: "rm -rf ~" },
    ]);
    // A carriage return would put the cursor back at the start of the line.
    expect(text("echo ok\rrm -rf ~")).toBe("echo ok\\rrm -rf ~");
  });

  it("says when visible characters are outside ASCII, without calling them hidden", () => {
    const shown = displayCommand("curl https://exаmple.com");
    expect(shown.hidden).toBe(false);
    expect(shown.nonAscii).toBe(true);
    expect(displayCommand("echo 'café'").nonAscii).toBe(true);
  });
});

describe("a hosted server's address", () => {
  it("is https, or loopback for tests", () => {
    expect(hostedOrigin("gram.example.com")).toBe("https://gram.example.com");
    expect(hostedOrigin(" https://gram.example.com/ ")).toBe("https://gram.example.com");
    expect(hostedOrigin("https://gram.example.com:8443")).toBe("https://gram.example.com:8443");
    expect(hostedOrigin("http://127.0.0.1:4000")).toBe("http://127.0.0.1:4000");
    expect(hostedOrigin("http://localhost:4000")).toBe("http://localhost:4000");
  });

  it("is refused over plain http, with a sign-in, a path or a query in it", () => {
    for (const typed of [
      "http://gram.example.com",
      "https://ada:pw@gram.example.com",
      "https://gram.example.com/team",
      "https://gram.example.com/?next=x",
      "https://gram.example.com/#x",
      "ftp://gram.example.com",
      "http://127.0.0.1.example.com",
      "",
      "https://",
    ])
      expect(hostedOrigin(typed), typed).toBeUndefined();
  });

  it("shows a look-alike name as punycode", () => {
    expect(hostedOrigin("https://grаm.example.com")).toBe("https://xn--grm-7cd.example.com");
  });
});

describe("checkHostedDiscovery", () => {
  const origin = "https://gram.example.com";
  const document = {
    version: 1,
    issuer: origin,
    name: "Example Co",
    client_id: "gram-desktop",
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    workspaces_endpoint: `${origin}/api/workspaces`,
    devices_endpoint: `${origin}/api/devices`,
    device_connect: "wss://gram.example.com/device/connect",
  };

  it("accepts a document whose every address is on the server's own origin", () => {
    expect(checkHostedDiscovery(origin, document)).toMatchObject({ ok: true });
    expect(
      checkHostedDiscovery(origin, {
        ...document,
        thread_import_endpoint: `${origin}/v1/operations/threads.import`,
        workspace_pages: `${origin}/w/`,
        workspace_pane_pages: `${origin}/pane/w/`,
        account_endpoint: `${origin}/api/account`,
      }),
    ).toMatchObject({ ok: true });
  });

  it("accepts plain addresses on loopback only", () => {
    const local = "http://127.0.0.1:4000";
    const plain = Object.fromEntries(
      Object.entries(document).map(([key, value]) => [
        key,
        typeof value === "string"
          ? value.replace("wss://gram.example.com", "ws://127.0.0.1:4000").replace(origin, local)
          : value,
      ]),
    );
    expect(checkHostedDiscovery(local, plain)).toMatchObject({ ok: true });
    expect(checkHostedDiscovery(origin, plain)).toMatchObject({ ok: false });
  });

  it("refuses another issuer, another origin, a downgrade and sign-in in an address", () => {
    for (const changed of [
      { issuer: "https://gram.example.org" },
      { issuer: `${origin}/` },
      { token_endpoint: "https://login.example.net/oauth/token" },
      { authorization_endpoint: "http://gram.example.com/oauth/authorize" },
      { workspaces_endpoint: "https://gram.example.com.evil.test/api/workspaces" },
      { devices_endpoint: "https://x:y@gram.example.com/api/devices" },
      { device_connect: "ws://gram.example.com/device/connect" },
      { device_connect: "wss://gram.example.com:444/device/connect" },
      { device_connect: "https://gram.example.com/device/connect" },
      // A thread is never sent anywhere but the server itself.
      { thread_import_endpoint: "https://elsewhere.example.net/threads" },
      { thread_import_endpoint: "http://gram.example.com/threads" },
      // Nor asked for from, or settled, anywhere else.
      { thread_export_endpoint: "https://elsewhere.example.net/threads/export" },
      { thread_settle_endpoint: "https://elsewhere.example.net/threads/settle" },
      // Work is sent, followed, answered and stopped only on the server itself.
      { thread_start_endpoint: "https://elsewhere.example.net/threads/start" },
      { thread_wait_endpoint: "https://elsewhere.example.net/threads/wait" },
      { thread_message_endpoint: "http://gram.example.com/threads/message" },
      { thread_stop_endpoint: "https://gram.example.com/threads/stop?as=other" },
      // A model call, with the person's sign-in, goes to the server itself alone.
      { models_endpoint: "https://models.example.net/models" },
      { models_endpoint: "http://gram.example.com/models" },
      // A worker machine is asked for, and its connection carried, on the server itself alone.
      { worker_machines_endpoint: "https://machines.example.net/worker-machines" },
      { worker_machine_connect: "wss://machines.example.net/worker-machines/connect" },
      { worker_machine_connect: "https://gram.example.com/worker-machines/connect" },
      // The server's own pages, in a window or the main window's pane, are on its origin alone.
      { workspace_pages: "https://pages.example.net/w/" },
      { workspace_pane_pages: "https://pages.example.net/pane/w/" },
      { workspace_pane_pages: "http://gram.example.com/pane/w/" },
      // Who the sign-in is for is asked of the server itself alone.
      { account_endpoint: "https://accounts.example.net/api/account" },
      { account_endpoint: "http://gram.example.com/api/account" },
      { version: 2 },
      { client_id: undefined },
    ])
      expect(
        checkHostedDiscovery(origin, { ...document, ...changed }),
        JSON.stringify(changed),
      ).toMatchObject({ ok: false });
    expect(checkHostedDiscovery(origin, "nope")).toMatchObject({ ok: false });
    expect(checkHostedDiscovery("http://gram.example.com", document)).toMatchObject({ ok: false });
  });

  it("keeps an agent's login addresses on the server's origin, refuses one elsewhere, and drops a template it can't fill", () => {
    const good = {
      import: `${origin}/agent-logins/import`,
      attempt: `${origin}/agent-logins/imports/{attemptId}`,
    };
    const kept = checkHostedDiscovery(origin, {
      ...document,
      agent_login_endpoints: { antigravity: good },
    });
    expect(kept.ok && kept.discovery.agent_login_endpoints).toEqual({ antigravity: good });
    expect(agentLoginAttemptAddress(good.attempt, "abcdefghijklmnop")).toBe(
      `${origin}/agent-logins/imports/abcdefghijklmnop`,
    );
    // A login is sent, and its attempt followed, on the server itself alone.
    for (const changed of [
      { import: "https://elsewhere.example.net/import" },
      { import: "http://gram.example.com/agent-logins/import" },
      { import: `${origin}/agent-logins/import?as=other` },
      { attempt: "https://elsewhere.example.net/imports/{attemptId}" },
      { attempt: "http://gram.example.com/agent-logins/imports/{attemptId}" },
      { attempt: `${origin}/agent-logins/imports/{attemptId}?x=1` },
    ])
      expect(
        checkHostedDiscovery(origin, {
          ...document,
          agent_login_endpoints: { antigravity: { ...good, ...changed } },
        }),
        JSON.stringify(changed),
      ).toMatchObject({ ok: false });
    for (const changed of [
      { attempt: `${origin}/agent-logins/imports/` },
      { attempt: `${origin}/agent-logins/{attemptId}/imports` },
      { attempt: `${origin}/agent-logins/imports/x{attemptId}` },
      { attempt: `${origin}/{attemptId}/imports/{attemptId}` },
    ]) {
      const checked = checkHostedDiscovery(origin, {
        ...document,
        agent_login_endpoints: { antigravity: { ...good, ...changed } },
      });
      expect(checked.ok, JSON.stringify(changed)).toBe(true);
      expect(checked.ok && checked.discovery.agent_login_endpoints, JSON.stringify(changed)).toBe(
        undefined,
      );
    }
    const other = checkHostedDiscovery(origin, {
      ...document,
      agent_login_endpoints: { someone: good },
    });
    expect(other.ok && other.discovery.agent_login_endpoints).toBe(undefined);
    // A login never goes in the clear: a plain loopback server keeps its sign-in, not these.
    const local = "http://127.0.0.1:4000";
    const plain = checkHostedDiscovery(local, {
      ...Object.fromEntries(
        Object.entries(document).map(([key, value]) => [
          key,
          typeof value === "string"
            ? value.replace("wss://gram.example.com", "ws://127.0.0.1:4000").replace(origin, local)
            : value,
        ]),
      ),
      agent_login_endpoints: {
        antigravity: {
          import: `${local}/agent-logins/import`,
          attempt: `${local}/agent-logins/imports/{attemptId}`,
        },
      },
    });
    expect(plain.ok).toBe(true);
    expect(plain.ok && plain.discovery.agent_login_endpoints).toBe(undefined);
  });

  it("keeps a mark on the server's origin or a data: image, and drops any other without refusing", () => {
    const svg = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;
    for (const logo_uri of [`${origin}/favicon.svg`, svg]) {
      const checked = checkHostedDiscovery(origin, { ...document, logo_uri });
      expect(checked.ok && checked.discovery.logo_uri, logo_uri).toBe(logo_uri);
    }
    for (const logo_uri of [
      "https://cdn.example.net/favicon.svg",
      "http://gram.example.com/favicon.svg",
      `${origin}/favicon.svg?track=1`,
      "javascript:alert(1)",
      `data:text/html;base64,${btoa("<script>alert(1)</script>")}`,
      `data:image/svg+xml;base64,${btoa("<html><script>alert(1)</script></html>")}`,
      `data:image/png;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}`,
    ]) {
      const checked = checkHostedDiscovery(origin, { ...document, logo_uri });
      expect(checked.ok, logo_uri).toBe(true);
      expect(checked.ok && "logo_uri" in checked.discovery, logo_uri).toBe(false);
    }
  });
});

describe("the device's service", () => {
  it("is exactly these calls, and none of a host's", () => {
    expect([...DeviceRpcs.requests.keys()].toSorted()).toEqual([
      "device.app",
      "device.asked",
      "device.cancel",
      "device.exec",
      "device.files.list",
      "device.files.read",
      "device.hello",
      "device.token",
    ]);
    for (const tag of HostRpcs.requests.keys())
      expect(DeviceRpcs.requests.has(tag), tag).toBe(false);
  });

  it("carries whether others wrote, and whether another person is known to have", () => {
    const by = {
      requestId: "r1",
      thread: { id: "t1", title: "Build" },
      actor: { id: "ada", name: "Ada" },
      folderId: "f-0123456789abcdef",
      othersWrote: true,
      anotherPerson: true,
    };
    const decode = Schema.decodeUnknownSync(DeviceRpcs.requests.get("device.exec")!.payloadSchema);
    expect(decode({ ...by, command: "ls", unknownYet: 1 })).toEqual({ ...by, command: "ls" });
  });

  it("has a hello with no room for a path, a machine name or a release", () => {
    const hello = {
      protocol: 1,
      deviceId: "d-0123456789abcdef01234567",
      platform: "darwin",
      capabilities: ["read", "exec"],
      folders: [{ id: "f-0123456789abcdef", label: "app" }],
    };
    expect(Object.keys(DeviceHello.fields).toSorted()).toEqual([
      "anyThread",
      "appTasks",
      "apps",
      "asks",
      "capabilities",
      "deviceId",
      "folders",
      "name",
      "platform",
      "protocol",
      "standing",
      "waits",
    ]);
    expect(Schema.decodeUnknownSync(DeviceHello)(hello)).toEqual(hello);
    expect(() =>
      Schema.decodeUnknownSync(DeviceHello)({ ...hello, standing: "/Users/ada/code/app" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeviceHello)({ ...hello, waits: "/Users/ada/code/app" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(DeviceHello)({
        ...hello,
        folders: [{ id: "/Users/ada/code/app", label: "app" }],
      }),
    ).toThrow();
  });
});

describe("what the code review asked to hold", () => {
  const origin = "https://gram.example.com";
  const document = {
    version: 1,
    issuer: origin,
    name: "Example Co",
    client_id: "gram-desktop",
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    workspaces_endpoint: `${origin}/api/workspaces`,
    devices_endpoint: `${origin}/api/devices`,
    device_connect: "wss://gram.example.com/device/connect",
  };

  it("refuses to sign text with a lone surrogate, which would encode like another", () => {
    for (const field of ["\ud800", "r\udfff", "a\ud83d"])
      expect(() => lengthPrefixed(["x", field]), JSON.stringify(field)).toThrow();
    expect(() => lengthPrefixed(["x", "😀"])).not.toThrow();
  });

  it("takes only ids that are printable ASCII", () => {
    const decode = Schema.decodeUnknownOption(HostedWorkspace);
    const workspace = { id: "w-1", name: "n", organisation: "o", role: "member", devices: "on" };
    expect(decode(workspace)._tag).toBe("Some");
    expect(decode({ ...workspace, id: "auth0|ada@example.com" })._tag).toBe("Some");
    for (const id of ["", "a b", "a\nb", "a‮b", "a\0", "r\ud800", "é", "x".repeat(129)])
      expect(decode({ ...workspace, id })._tag, JSON.stringify(id)).toBe("None");
  });

  it("never turns a fraction of a millisecond into no timeout at all", () => {
    for (const asked of [0.5, 0.999, -0.5, 1e-9])
      expect(deviceTimeout(asked), String(asked)).toBe(DEVICE_TIMEOUT_DEFAULT_MS);
    expect(deviceTimeout(1.9)).toBe(1);
  });

  it("refuses a command of nothing but blanks", () => {
    expect(deviceCommandProblem("  \n\t ")).toBe("too-large");
    expect(deviceCommandProblem("x".repeat(DEVICE_COMMAND_MAX_BYTES + 1))).toBe("too-large");
  });

  it("refuses an address spelled so that another reader would find another host", () => {
    for (const changed of [
      { token_endpoint: "https://gram.example.com\\@evil.test/oauth/token" },
      { token_endpoint: "https:\\\\gram.example.com\\oauth\\token" },
      { token_endpoint: "https:gram.example.com/oauth/token" },
      { token_endpoint: " https://gram.example.com/oauth/token" },
      { token_endpoint: "https://gram.exa\tmple.com/oauth/token" },
      { token_endpoint: "https://GRAM.example.com/oauth/token" },
      { devices_endpoint: `${origin}/api/devices/../../x` },
      { devices_endpoint: `${origin}/api/devices?x=1` },
      { devices_endpoint: `${origin}/api/devices#frag` },
      { devices_endpoint: `${origin}/api/devices?` },
      { device_connect: "wss://gram.example.com/device/connect?workspace=other" },
      { client_id: "" },
      { client_id: "gram desktop" },
    ])
      expect(
        checkHostedDiscovery(origin, { ...document, ...changed }),
        JSON.stringify(changed),
      ).toMatchObject({ ok: false });
  });

  it("refuses an origin that isn't written the one way Gram writes it", () => {
    for (const spelled of [`${origin}/`, "HTTPS://gram.example.com", `${origin}:443`])
      expect(
        checkHostedDiscovery(spelled, { ...document, issuer: spelled }),
        spelled,
      ).toMatchObject({ ok: false });
  });

  it("bounds what a request and an answer may carry", () => {
    const hello = {
      protocol: 1,
      deviceId: `d-${"a".repeat(24)}`,
      platform: "linux",
      capabilities: ["read"],
      folders: [],
    };
    const decode = Schema.decodeUnknownOption(DeviceHello);
    expect(decode(hello)._tag).toBe("Some");
    expect(decode({ ...hello, protocol: 0 })._tag).toBe("None");
    const folder = { id: `f-${"a".repeat(16)}`, label: "app" };
    expect(decode({ ...hello, folders: Array.from({ length: 33 }, () => folder) })._tag).toBe(
      "None",
    );
    expect(decode({ ...hello, capabilities: ["read", "exec", "read"] })._tag).toBe("None");
    const entry = Schema.decodeUnknownOption(DeviceFileEntry);
    expect(entry({ name: "a", kind: "file", size: -1 })._tag).toBe("None");
    const exec = DeviceRpcs.requests.get("device.exec");
    expect(exec).toBeDefined();
  });
});

describe("HostedAccount", () => {
  const decode = Schema.decodeUnknownOption(HostedAccount);
  it("takes a subject, a name and, if the server has one, an address", () => {
    expect(decode({ sub: "person-ada", name: "Ada" })._tag).toBe("Some");
    expect(decode({ sub: "person-ada", name: "Ada", email: "ada@example.com" })._tag).toBe("Some");
  });
  it("refuses an answer with no subject, a blank or unprintable one, or no name", () => {
    for (const answer of [
      { name: "Ada" },
      { sub: "", name: "Ada" },
      { sub: "person ada", name: "Ada" },
      { sub: "person-ada" },
      { sub: "person-ada", name: "" },
      { sub: "person-ada", name: "x".repeat(129) },
      { sub: "person-ada", name: "Ada", email: 1 },
    ])
      expect(decode(answer)._tag, JSON.stringify(answer)).toBe("None");
  });
});

describe("an app a device can't start", () => {
  const said = { kind: "refused", why: "app-unavailable", cantStart: true } as const;

  it("is told apart by a server that knows of it, and plainly refused to an older one", () => {
    expect(Schema.decodeUnknownSync(DeviceAppResult)(said)).toEqual(said);
    const older = Schema.Union([Schema.Struct({ kind: Schema.Literal("closed") }), DeviceRefused]);
    expect(Schema.decodeUnknownSync(older)(said)).toEqual({
      kind: "refused",
      why: "app-unavailable",
    });
  });
});
