import * as Effect from "effect/Effect";

import { HttpServerResponse } from "../platform/unstable.ts";
import { ORIGIN_KEY_FRAGMENT, tokenCookieName } from "./auth.ts";

/** A redeemed boot: sets the launch cookie and hands the page `key` in the URL's fragment. */
export const bootRedirect = (port: number, launchCookie: string, key: string) =>
  HttpServerResponse.redirect(`/#${ORIGIN_KEY_FRAGMENT}${key}`, { status: 302 }).pipe(
    HttpServerResponse.setCookie(tokenCookieName(port), launchCookie, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    }),
    Effect.orDie,
  );
