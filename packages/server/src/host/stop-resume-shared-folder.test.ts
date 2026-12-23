// Which thread's kept work a folder that several threads share is put back with (`resumeHost`).

import { describe, expect, it } from "@effect/vitest";
import type { HostStopRestored } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { cloneIdentityOf } from "./repos.ts";
import { makeStopMarks } from "./stop-marks.ts";
import { COMMIT, MACHINE, thread, URL } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";
import type { RestoreRequest } from "./stop.ts";

describe("resuming a folder several threads share", () => {
  it.effect("puts a shared folder back with the work of the thread active last", () =>
    Effect.gen(function* () {
      const cwd = "/clones/widgets";
      const shared = { path: cwd, cloneIdentity: cloneIdentityOf(URL)! };
      const old = { ...thread("t-old", shared), lastActivityAt: 1 };
      const current = { ...thread("t-current", shared), lastActivityAt: 2 };
      const asked: Array<string> = [];
      const deps = {
        hosts: {
          connection: () =>
            Effect.succeed({
              git: { present: () => Effect.succeed(false) },
              stop: {
                restore: (request: RestoreRequest) =>
                  Effect.sync((): HostStopRestored => {
                    asked.push(request.threadId);
                    return { restored: true, commit: COMMIT, source: "ref" };
                  }),
              },
            }),
          stops: makeStopMarks(),
        },
        store: { listThreads: Effect.succeed([old, current]) },
        runtimes: { startSession: () => Effect.void },
      } as unknown as StopResumeDeps;
      yield* resumeHost(deps, MACHINE);
      expect(asked).toEqual(["t-current"]);
    }),
  );
});
