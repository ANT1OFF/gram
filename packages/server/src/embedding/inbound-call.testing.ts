import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { run } from "../git/test-repo.ts";

export interface Answer {
  readonly status: number;
  readonly body: string;
  /** The first cookie the answer set, if any. */
  readonly cookie: string;
}

/** One request to a server under test, as a service inside the deployment sends it. */
export const call = (
  port: number,
  path: string,
  options: {
    readonly method?: string;
    readonly token?: string | undefined;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
    /** The `Host` a service inside the deployment sends: never loopback's. */
    readonly host?: string;
  } = {},
) =>
  Effect.promise(
    () =>
      new Promise<Answer>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: options.method ?? "POST",
            agent: false,
            headers: {
              host: options.host ?? "gram.workspace.svc.cluster.local:8080",
              ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
              ...(options.body === undefined ? {} : { "content-type": "application/json" }),
              ...options.headers,
            },
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (body += chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                body,
                cookie: res.headers["set-cookie"]?.[0] ?? "",
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(options.body === undefined ? undefined : JSON.stringify(options.body));
      }),
  );

/** Bare origins of the clones, which git here reaches in place of github.com/acme. */
export const localOrigins = (tmp: string, clones: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const origins = join(tmp, "origins");
      mkdirSync(origins, { recursive: true });
      for (const name of ["api", "web"])
        run(join(clones, name), "clone", "-q", "--bare", ".", join(origins, name));
      const config = join(tmp, "origins.gitconfig");
      writeFileSync(config, `[url "${origins}/"]\n\tinsteadOf = https://github.com/acme/\n`);
      const before = process.env["GIT_CONFIG_GLOBAL"];
      process.env["GIT_CONFIG_GLOBAL"] = config;
      return { origins, before };
    }),
    ({ before }) =>
      Effect.sync(() => {
        if (before === undefined) delete process.env["GIT_CONFIG_GLOBAL"];
        else process.env["GIT_CONFIG_GLOBAL"] = before;
      }),
  ).pipe(Effect.map(({ origins }) => origins));
