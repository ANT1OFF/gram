/**
 * The most worker machines the app relays at once, and the longest `relays` list it takes: a
 * longer one is dropped whole, so the server never sends more.
 */
export const WORKER_MACHINE_RELAYS_MOST = 64;

/**
 * The close code the relay server ends a connection with when it is stopping (a drain, a rollout):
 * nothing is wrong with the connection, and a dial made now reaches a relay server that isn't. So
 * whoever dials it, a host or the app carrying a relay, dials again at once, with its backoff reset.
 */
export const RELAY_STOPPING_CLOSE_CODE = 4307;
