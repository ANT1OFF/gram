import { expect, it } from "@effect/vitest";
import { WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { storeLosses } from "./limit-notices.ts";
import { failureKind } from "./store-conflicts.ts";

it.effect("groups nearby losses, reports distinct versions and clears a recovered path", () =>
  Effect.gen(function* () {
    const notices: string[] = [];
    const loss = yield* storeLosses((notice) => Effect.sync(() => notices.push(notice.text)));
    const ws = WorkspaceId.make("ws");
    yield* loss(ws, "a.md", "A");
    yield* loss(ws, "b.md", "B");
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("a.md");
    expect(notices[0]).toContain("b.md");
    yield* loss(ws, "a.md", "A");
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(1);
    yield* loss(ws, "c.md", "C");
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(2);
    expect(notices[1]).toContain("c.md");
    yield* loss(ws, "c.md", "D");
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(3);
    yield* loss(ws, "c.md", undefined);
    yield* loss(ws, "c.md", "D");
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(4);
  }).pipe(Effect.scoped),
);

it.effect("logs the filesystem code through wrapped errors without the error message", () =>
  Effect.gen(function* () {
    const error = Object.assign(new Error("file contents"), { code: "ENOENT" });
    const exit = yield* Effect.exit(Effect.tryPromise(() => Promise.reject(error)));
    if (exit._tag !== "Failure") throw new Error("expected a failed read");
    expect(failureKind(exit.cause)).toBe("ENOENT");
  }),
);

it.effect("groups a sustained run of storage failures into one notice", () =>
  Effect.gen(function* () {
    const notices: string[] = [];
    const loss = yield* storeLosses((notice) => Effect.sync(() => notices.push(notice.text)));
    const ws = WorkspaceId.make("ws");
    for (let n = 0; n < 25; n++) {
      yield* loss(ws, `report-${n}.md`, "v");
      yield* TestClock.adjust("200 millis");
    }
    yield* TestClock.adjust("1 second");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("report-0.md");
    expect(notices[0]).toContain("15 more");
  }).pipe(Effect.scoped),
);

it.effect("groups edits a second apart after a store outage starts", () =>
  Effect.gen(function* () {
    const notices: string[] = [];
    const loss = yield* storeLosses((notice) => Effect.sync(() => notices.push(notice.text)));
    const ws = WorkspaceId.make("ws");
    for (let n = 0; n < 12; n++) {
      yield* loss(ws, `report-${n % 3}.md`, String(n), true);
      yield* TestClock.adjust("1 second");
    }
    expect(notices).toHaveLength(1);
    yield* TestClock.adjust("2 minutes");
    expect(notices).toHaveLength(2);
    for (let n = 0; n < 3; n++) expect(notices[1]).toContain(`report-${n}.md`);
  }).pipe(Effect.scoped),
);
