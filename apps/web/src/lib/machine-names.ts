const FIRST = (
  "Amber Bold Bright Calm Clever Copper Coral Crisp Gentle Golden Green Happy Ivory Jolly " +
  "Kind Lively Lucky Mellow Merry Misty Nimble Noble Quiet Rapid Silver Sunny Swift Tidy " +
  "Velvet Warm Wise Young"
).split(" ");

const SECOND = (
  "Badger Bay Beacon Brook Cedar Comet Creek Delta Falcon Fern Field Finch Forest Harbor " +
  "Heron Hill Lake Lantern Maple Meadow Otter Peak Pine Reef River Robin Spruce Summit Tide " +
  "Valley Willow Wren"
).split(" ");

const RANDOM_PART = "(?:(?=[a-z]*[0-9])[a-z0-9]{10,}|[a-z0-9]{20,})";
const MACHINE_ID = new RegExp(`^[a-z]{1,16}[_-]${RANDOM_PART}$`, "i");
const WORD_LIKE_ID = /\b[a-z]{1,16}[_-][a-z0-9]{10,}\b/gi;

/** Whether `name` is a short prefix and a long random part: an id, not a name anyone chose. */
export const isMachineId = (name: string): boolean => MACHINE_ID.test(name);

/**
 * Two words for a machine's id (FNV-1a over it picks them), the same on every screen and after a
 * restart with nothing stored. Whoever runs hosted machines often registers each under its own id,
 * which says nothing to a person; the id stays the machine's identity, and a machine a person
 * named or joined keeps its name.
 */
export const friendlyName = (id: string): string => {
  let hash = 0x811c9dc5;
  for (let at = 0; at < id.length; at++) {
    hash = Math.imul(hash ^ id.charCodeAt(at), 0x01000193) >>> 0;
  }
  return `${FIRST[hash % FIRST.length]} ${SECOND[(hash >>> 16) % SECOND.length]}`;
};

/** A sentence from elsewhere with each machine id in it said by its name. */
export const readableNames = (text: string): string =>
  text.replace(WORD_LIKE_ID, (word) => (isMachineId(word) ? friendlyName(word) : word));

/**
 * The machines shown together, each hosted one with a machine-made name renamed and its id kept
 * as `machineId`. Two that would share a name each take the last three characters of their id.
 */
export function namedMachines<M extends { readonly name: string }>(
  machines: ReadonlyArray<M>,
  hosted: (machine: M) => boolean,
): ReadonlyArray<M & { readonly machineId?: string }> {
  const named = machines.map((machine) =>
    hosted(machine) && isMachineId(machine.name)
      ? { ...machine, name: friendlyName(machine.name), machineId: machine.name }
      : machine,
  ) as ReadonlyArray<M & { readonly machineId?: string }>;
  const count = new Map<string, number>();
  for (const { name } of named) count.set(name, (count.get(name) ?? 0) + 1);
  return named.map((machine) =>
    machine.machineId !== undefined && (count.get(machine.name) ?? 0) > 1
      ? { ...machine, name: `${machine.name} (${machine.machineId.slice(-3)})` }
      : machine,
  );
}
