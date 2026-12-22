import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import * as Effect from "effect/Effect";

/** A plain request to the server, as the proxy (or anyone who reached the port) would send it. */
export const get = (port: number, path: string, headers: Record<string, string> = {}) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string; setCookie: string }>((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port, path, headers, agent: false }, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body,
              setCookie: res.headers["set-cookie"]?.[0] ?? "",
            }),
          );
        });
        req.on("error", reject);
        req.end();
      }),
  );

/** A POST of `body`, as the proxy would pass it on. */
export const post = (
  port: number,
  path: string,
  body: string,
  headers: Record<string, string> = {},
) =>
  Effect.promise(
    () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            agent: false,
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              ...headers,
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.on("error", reject);
        req.end(body);
      }),
  );

/** The status a WebSocket upgrade of `/ws` gets: 101 when accepted. */
export const upgrade = (port: number, headers: Record<string, string>) =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          host: "127.0.0.1",
          port,
          path: "/ws",
          agent: false,
          headers: {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": randomBytes(16).toString("base64"),
            ...headers,
          },
        });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      }),
  );
