// What the server logs of a window's connections, over a real server behind a proxy that signs in.

import { WebSocket } from "@effect/platform-node/NodeWS";
import { afterAll, expect, layer } from "@effect/vitest";
import { AFTER_SILENCE } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import { once } from "node:events";
import { vi } from "vitest";
import { removeDir } from "../git/test-repo.ts";
import { IDENTITY_HEADER } from "./fronted-identity.ts";
import { dataDirs, info, proxy, server } from "./fronted-sign-in.testing.ts";

const lines: Array<{ readonly message: string; readonly said: Readonly<Record<string, unknown>> }> =
  [];
const capture = Logger.make(({ message, fiber }) => {
  lines.push({
    message: String(message),
    said: { ...fiber.getRef(References.CurrentLogAnnotations) },
  });
});
const linesOf = (message: string) =>
  lines.filter((line) => line.message.includes(message)).map(({ said }) => said);

afterAll(() => {
  for (const dir of dataDirs) removeDir(dir);
});

layer(server(true).pipe(Layer.provideMerge(Logger.layer([capture]))), {
  excludeTestServices: true,
})("a window's socket on the server", (it) => {
  it.effect("logs what the window says of its last one, four numbers alone, and its end", () =>
    Effect.gen(function* () {
      const { port } = yield* info;
      yield* Effect.promise(async () => {
        for (const said of ["1-2-3-4", "words", "1"]) {
          const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${AFTER_SILENCE}=${said}`, {
            headers: { [IDENTITY_HEADER]: proxy.statement() },
          });
          await once(socket, "open");
          const pong = once(socket, "message");
          const asked = once(socket, "ping");
          socket.send('{"_tag":"Ping"}');
          expect(String((await pong)[0])).toBe('{"_tag":"Pong"}');
          await asked;
          socket.close();
          await once(socket, "close");
        }
        await vi.waitFor(() => expect(linesOf("window socket: closed")).toHaveLength(3));
      });
      expect(linesOf("dropped its last one for silence")).toEqual([
        { deliveredMs: 1, countedMs: 2, unsentBytes: 3, openMs: 4 },
      ]);
      expect(linesOf("window socket: closed")[0]).toMatchObject({ code: 1005, unsentBytes: 0 });
    }),
  );
});
