import * as Effect from "effect/Effect";
import { expect, test } from "vitest";

import { callsAnswered, run } from "./rpc-client";

test("waits for a call, and for the one its answer leads to", async () => {
  const done: string[] = [];
  const started = run(Effect.sleep(20)).then(async () => {
    done.push("made");
    await run(Effect.sleep(20));
    done.push("sent");
  });
  await callsAnswered(1_000, 5);
  expect(done).toEqual(["made", "sent"]);
  await started;
});

test("counts a call that failed as answered, and gives up on one that never is", async () => {
  await expect(run(Effect.fail("no"))).rejects.toBe("no");
  await callsAnswered(1_000, 5);
  const never = new AbortController();
  const hanging = run(Effect.never, never.signal).catch(() => "stopped");
  await callsAnswered(30, 5);
  never.abort();
  expect(await hanging).toBe("stopped");
});
