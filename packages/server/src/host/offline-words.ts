import type { HostId, MachineProviderWord, MachineState } from "@gram/contracts";

/**
 * What a machine that isn't dialled in shows beside why (`RemoteHostsShape.states`), kept in memory
 * only, each told again whenever it matters: what whoever runs it last said of it, the mark of the
 * hosted server it came through, and whether this computer is signed out of that server.
 */

/** That this computer is signed out of a hosted server (`RemoteHostsShape.signedOutSaid`). */
export interface SignedOut {
  /** Epoch ms since it was first said. */
  readonly since: number;
  readonly why: string;
  /** How many times it has been said since it was last forgotten. */
  readonly told: number;
}

/** Whether two provider words say the same, whenever each was heard: the first is kept. */
export const sameWord = (
  a: MachineProviderWord | undefined,
  b: MachineProviderWord | undefined,
): boolean =>
  JSON.stringify(a === undefined ? a : { ...a, at: 0 }) ===
  JSON.stringify(b === undefined ? b : { ...b, at: 0 });

const SIGNED_OUT_WHY_MOST_CHARACTERS = 300;

export const makeOfflineWords = (options: {
  readonly now: () => number;
  /** Something `states` shows changed. */
  readonly changed: () => void;
  /** The hosted server a machine came through, where it came through one. */
  readonly viaOf: (id: HostId) => { readonly via?: string; readonly viaName?: string } | undefined;
}) => {
  const logos = new Map<string, string>();
  const providerWords = new Map<HostId, MachineProviderWord>();
  const signedOut = new Map<string, SignedOut>();
  const signedOutOf = (id: HostId): SignedOut | undefined => {
    const via = options.viaOf(id)?.via;
    return via === undefined ? undefined : signedOut.get(via);
  };
  return {
    providerWord: (id: HostId) => providerWords.get(id),
    forget: (id: HostId) => {
      providerWords.delete(id);
    },
    signedOutOf,
    hostedOf: (id: HostId): Pick<MachineState, "hosted"> => {
      const machine = options.viaOf(id);
      if (machine?.via === undefined || machine.viaName === undefined) return {};
      const logo = logos.get(machine.via);
      return { hosted: { name: machine.viaName, ...(logo === undefined ? {} : { logo }) } };
    },
    hostedLogo: (origin: string, logo: string | undefined) => {
      if (logos.get(origin) === logo) return;
      if (logo === undefined) logos.delete(origin);
      else logos.set(origin, logo);
      options.changed();
    },
    providerSaid: (id: HostId, word: MachineProviderWord | undefined) => {
      if (sameWord(word, providerWords.get(id))) return;
      if (word === undefined) providerWords.delete(id);
      else providerWords.set(id, word);
      options.changed();
    },
    signedOutSaid: (origin: string, why: string | undefined) => {
      const before = signedOut.get(origin);
      if (why === undefined) {
        if (before === undefined) return;
        signedOut.delete(origin);
      } else
        signedOut.set(origin, {
          since: before?.since ?? options.now(),
          why: [...why].slice(0, SIGNED_OUT_WHY_MOST_CHARACTERS).join(""),
          told: (before?.told ?? 0) + 1,
        });
      if (before === undefined || why === undefined) options.changed();
    },
  };
};
