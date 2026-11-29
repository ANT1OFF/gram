import * as Schema from "effect/Schema";

/**
 * Hosted features: running Gram as the control plane of a hosted or self-hosted install, behind
 * another service, and signing this desktop in to such a server. A security boundary, so opt-in:
 * with it off the server behaves as the desktop app's own, whatever else its environment says.
 * `GRAM_EMBEDDING` is the exception: `1` or `0` sets this switch as the server starts, desktop or
 * headless.
 */
export const HostingSettings = Schema.Struct({
  /**
   * Every hosted feature is off unless this is on. Read through `embeddingOn`. A server with no
   * window to turn it on in takes it from `GRAM_EMBEDDING`. It was `experimental.embedding` until
   * November 2026; migration `0019_graduated_settings` moved a stored choice here.
   */
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type HostingSettings = typeof HostingSettings.Type;

/**
 * The hosted features switch under the name it had until November 2026, kept only as a mirror for
 * a web app and a server from either side of the rename: the server answers it beside
 * `hosting.enabled` (`withHostingMirror`), and `embeddingOn` reads it where an older server sent
 * nothing else. It is never stored (a stored one moves to `hosting.enabled` as it is read), and
 * no patch carries it. Drop it once embedders have moved both their pins past the rename.
 */
export const HostingMirror = Schema.Struct({
  embedding: Schema.optionalKey(Schema.Boolean),
});

/**
 * Whether the hosted features are on (`hosting.enabled`): off unless turned on. Each feature for
 * running Gram behind another service checks this before anything of its own. A web app talking
 * to a server from before the rename reads that server's old name (`HostingMirror`); a server's
 * own settings never hold it.
 */
export const embeddingOn = (settings: {
  readonly hosting?: HostingSettings | undefined;
  readonly experimental?: typeof HostingMirror.Type | undefined;
}): boolean => (settings.hosting?.enabled ?? settings.experimental?.embedding) === true;

/**
 * `settings` as the server answers them: with the hosted features switch under its old name too,
 * so a web app from before the rename reads it (`HostingMirror`).
 */
export const withHostingMirror = <S extends { readonly hosting?: HostingSettings | undefined }>(
  settings: S,
): S & { readonly experimental: typeof HostingMirror.Type } => ({
  ...settings,
  experimental: { embedding: embeddingOn(settings) },
});
