import * as Effect from "effect/Effect";
import { createServer, type Socket } from "node:net";

export const exitGate = Effect.gen(function* () {
  const server = createServer();
  let socket: Socket | undefined;
  const connected = new Promise<Socket>((resolve) =>
    server.once("connection", (connection) => {
      socket = connection;
      resolve(connection);
    }),
  );
  yield* Effect.promise(
    () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      socket?.destroy();
      server.close();
    }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return { port: address.port, connected };
});
