const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The origin of the address a person typed for a hosted server, or undefined when it isn't one
 * Gram will use: `https:` only, except loopback for tests, with no sign-in, path, query or
 * fragment in it. The host is in its ASCII form, so a look-alike name shows as punycode.
 */
export const hostedOrigin = (typed: string): string | undefined => {
  const text = typed.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "" || (url.pathname !== "/" && url.pathname !== ""))
    return undefined;
  if (url.protocol === "https:") return url.origin;
  return url.protocol === "http:" && LOOPBACK.has(url.hostname) ? url.origin : undefined;
};
