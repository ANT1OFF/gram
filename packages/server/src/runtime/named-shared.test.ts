import type { AgentSession } from "@gram/agents";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { namedSharedPaths, withNamedSharedFiles } from "./named-shared.ts";

describe("the shared-folder files a message names", () => {
  it("are its <shared>/… paths, once each, as the folder carries them", () => {
    expect(
      namedSharedPaths(
        "See <shared>/notes/plan.md, then <shared>/frames/0412.png. Again: `<shared>/notes/plan.md`; " +
          "not <shared>/../etc/passwd, <shared>/.env or <shared>/a.png.gram-remote, and (<shared>/out/report.html)",
      ),
    ).toEqual(["notes/plan.md", "frames/0412.png", "out/report.html"]);
    expect(namedSharedPaths("no shared files here")).toEqual([]);
  });
});

describe("a session that brings named files first", () => {
  it("delivers a message and a steer only once the files are brought, and passes the rest through", async () => {
    const order: string[] = [];
    const interrupt = Effect.sync(() => order.push("interrupt"));
    const session = {
      interrupt,
      send: (input: { text: string }) => Effect.sync(() => order.push(`send ${input.text}`)),
      steer: (input: { text: string }) => Effect.sync(() => order.push(`steer ${input.text}`)),
    } as unknown as AgentSession;
    const wrapped = withNamedSharedFiles(session, (text) =>
      Effect.sync(() => order.push(`bring ${text}`)),
    );
    await Effect.runPromise(wrapped.send({ text: "a" }));
    await Effect.runPromise(wrapped.steer({ text: "b" }));
    expect(order).toEqual(["bring a", "send a", "bring b", "steer b"]);
    await Effect.runPromise(wrapped.interrupt);
    expect(order.at(-1)).toBe("interrupt");
  });
});
