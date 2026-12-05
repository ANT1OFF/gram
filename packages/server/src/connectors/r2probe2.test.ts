import { it } from "vitest";
import { presentable } from "./presentable.ts";
const base = { name: "x", scope: "user" as const, transport: "stdio" as const, carriesValues: false };
it("p2", () => {
  for (const args of [
    ["-y", "@modelcontextprotocol/server-postgres", "postgresql://app:synthetic'pw@db.example.test/app"],
    ["-y", "@modelcontextprotocol/server-postgres", "postgresql://app:synthetic\"pw@db.example.test/app"],
    ["-y", "@modelcontextprotocol/server-postgres", "postgresql://app:synthetic>pw@db.example.test/app"],
    ["-y", "@modelcontextprotocol/server-postgres", "postgresql://app:synthetic pw@db.example.test/app"],
    ["host=db.example.test user=app password=synthetic-kv"],
    ["--dsn", "postgresql://app:synthetic-dsn@db/app"],
  ]) {
    const out = presentable({ ...base, command: "npx", args });
    console.log(/synthetic/.test(JSON.stringify(out.args)) ? "LEAK" : "ok  ", JSON.stringify(out.args), out.carriesValues);
  }
});
