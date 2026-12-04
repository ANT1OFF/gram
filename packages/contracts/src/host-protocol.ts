/**
 * The host protocol's version. Between releases the protocol only grows: a new call, a new optional
 * field, a new feature a host names in its hello. So a control plane and a host on different
 * releases keep working together, each without what the other doesn't have yet, and updating one
 * doesn't make the other restart. `rpc/host-compat.test.ts` holds every change to that, against the
 * protocol as each release since 1.19.0 spoke it (`rpc/host-released/<release>.json`).
 *
 * Bump it only for a break decided on purpose: a message either side already sends changing in a
 * way a released build can't read. A control plane then refuses a host outside
 * `HOST_PROTOCOL_OLDEST` to this version, its hello says so, and a joined machine shows as needing
 * an update. `HostHello`'s `protocol`, `hostId` and `release` stay readable by every build, so a
 * mismatch is always told apart from a host that didn't answer.
 */
export const HOST_PROTOCOL_VERSION = 2;

/**
 * The oldest protocol version this build's control plane still talks to. Raise it only when what a
 * host of that version sends can no longer be read.
 */
export const HOST_PROTOCOL_OLDEST = 2;
