import { it } from "vitest";
import { presentable } from "./presentable.ts";

const base = { name: "x", scope: "user" as const, transport: "stdio" as const, carriesValues: false };
it("presentable probes", () => {
  const argSets: Array<ReadonlyArray<string>> = [
    ["mcp-remote", "https://demo:synthetic-password@example.test/mcp?sig=synthetic-signature"],
    ["mcp-remote", "https://example.test/mcp?synthetic-bare-token"],
    ["mcp-remote", "https://example.test/mcp#access_token=synthetic-frag"],
    ["mcp-remote", "https://u:pa'ss-synthetic@example.test/mcp"],
    ["mcp-remote", "https://example.test/mcp?sig=abc'synthetic-tail"],
    ["mcp-remote", "https://example.test/mcp?sig=abc\"synthetic-tail"],
    ["mcp-remote", "https://example.test/mcp?sig=abc<synthetic-tail"],
    ["mcp-remote", "//demo:synthetic-password@example.test/mcp"],
    ["mcp-remote", "example.test/mcp?token=synthetic-noscheme"],
    ["mcp-remote", "example.test/mcp?sig=synthetic-noscheme2"],
    ["-H", "Authorization: Bearer synthetic-bearer-hval"],
    ["--header", "X-Api: synthetic-hval"],
    ["-e", "GITHUB_TOKEN=synthetic-env-arg"],
    ["--env", "MY_API_KEY=synthetic-env-arg2"],
    ["API_KEY=synthetic-env-arg3"],
    ["--key", "synthetic-key-val"],
    ["-k", "synthetic-key-val2"],
    ["--api-key=synthetic-inline"],
    ["--pat", "synthetic-pat"],
    ["--bearer", "synthetic-bear"],
    ["--connection-string", "postgres://user:synthetic-dbpass@db.example.test/db"],
    ["postgresql://user:synthetic-dbpass2@db.example.test:5432/db"],
    ["mongodb+srv://user:synthetic-mongo@cluster.example.test/db"],
    ["redis://:synthetic-redis@host:6379"],
    ["https://demo:synthetic%40pass@example.test/mcp"],
    ["https://demo:synthetic-pw@example.test:99999/mcp"],
    ["https://demo:synthetic-pw@exa mple.test/mcp"],
    ["https://demo:synthetic-pw@[::1/mcp"],
    ["HTTPS://demo:synthetic-upper@example.test/mcp"],
    ["--url=https://demo:synthetic-inline-url@example.test/mcp"],
    ["{\"url\":\"https://demo:synthetic-json@example.test\"}"],
    ["https://example.test/mcp?a=1&sk-synthetic-bare2"],
    ["https://example.test/mcp;jsessionid=synthetic-matrix"],
    ["https://example.test/synthetic-path-token-abcdef0123456789abcdef0123456789/mcp"],
    ["ws://demo:synthetic-ws@example.test"],
    ["https:/\\demo:synthetic-weird@example.test"],
  ];
  for (const args of argSets) {
    const out = presentable({ ...base, command: "npx", args });
    const leaked = JSON.stringify(out.args).match(/synthetic[-%\w]*/g);
    console.log(leaked ? "LEAK" : "ok  ", JSON.stringify(args), "=>", JSON.stringify(out.args), "carries", out.carriesValues);
  }
  for (const url of [
    "https://example.test/mcp?synthetic-bare",
    "https://example.test/mcp?Synthetic=1",
    "https://example.test/mcp?apikey=synthetic-v",
    "https://example.test/mcp?synthetictokenname=1",
    "https://example.test/mcp#synthetic-frag",
    "https://demo:synthetic-pw@example.test/mcp",
    "https://demo:synthetic-pw@exa mple.test/mcp",
    "https://example.test/mcp?x=%ZZsynthetic",
    "https://example.test/mcp?%ZZsynthetic=1",
    "https://example.test/mcp?a.b=synthetic",
    "https://example.test/ghp_syntheticAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/mcp",
  ]) {
    const out = presentable({ ...base, transport: "http", url, command: undefined } as never);
    console.log(/synthetic/i.test(out.url ?? "") ? "LEAK" : "ok  ", url, "=>", out.url, "carries", out.carriesValues);
  }
  const cmd = presentable({ ...base, command: "env GITHUB_TOKEN=synthetic-cmd npx", args: [] });
  console.log("cmd", cmd.command);
});
