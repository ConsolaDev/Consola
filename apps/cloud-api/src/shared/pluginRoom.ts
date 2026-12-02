/*
 * How much plugin marketplaces may hold (CON-268), for the two parts that keep them: the public
 * plugin catalog (`catalog`) and `company`, for a workspace's private ones. A sync's save counts what
 * is really stored, each text once by its digest, in its own transaction, and asks here what fits.
 * Plain TypeScript, no I/O.
 */

/** Why a plugin was left out: its marketplace is full, or its workspace is. */
export type NoRoom = 'marketplace' | 'workspace';

/** What is stored, and may be, in bytes of text. */
export type Room = {
  /** What one marketplace may hold. */
  most: number;
  /** What its workspace's other private marketplaces hold, and all of them may: a private one's. */
  workspace?: { others: number; most: number };
};

/**
 * How many of the plugins a sync read fit, in their order: `base` is what stays stored whatever is
 * kept of them, and each of `added` what its plugin stores beyond that and the ones before it. Past
 * the first that does not fit, none does, and `reason` says what was full.
 */
export function howManyFit(
  room: Room,
  base: number,
  added: readonly number[],
): { fit: number; reason: NoRoom } {
  let total = base;
  const reasonAt = (bytes: number): NoRoom | null => {
    if (bytes > room.most) return 'marketplace';
    const { workspace } = room;
    return workspace && workspace.others + bytes > workspace.most ? 'workspace' : null;
  };
  for (const [index, bytes] of added.entries()) {
    total += bytes;
    const reason = bytes === 0 ? null : reasonAt(total);
    if (reason !== null) return { fit: index, reason };
  }
  return { fit: added.length, reason: 'marketplace' };
}

/** A plugin a sync read, in the order it read them. `old` is whether its stored row may stay. */
export type ReadPlugin<Folder> = { name: string; folder: Folder; old: Folder | null };

/**
 * Which of the plugins a sync read have no room, by name: the one way both stores' saves ask. All
 * of them are tried first in place of their stored versions. When that is too much, each stored
 * version that may stay is counted too, and the plugins past what fits keep it, or are left out.
 * `bytesOf` is the store's own count, of what it really holds for these folders together: the
 * first's bytes, and what each of the next adds.
 */
export async function withoutRoom<Folder>(given: {
  room: Room;
  /** What stays stored whatever becomes of `read`: other entries', and what installs are of. */
  staying: readonly Folder[];
  read: readonly ReadPlugin<Folder>[];
  bytesOf(
    base: readonly Folder[],
    added: readonly Folder[],
  ): Promise<{ base: number; added: number[] }>;
}): Promise<Map<string, NoRoom>> {
  const { room, staying, read, bytesOf } = given;
  const folders = read.map(({ folder }) => folder);
  const none = new Map<string, NoRoom>();
  if (read.length === 0) return none;
  const all = await bytesOf(staying, folders);
  if (howManyFit(room, all.base, all.added).fit === read.length) return none;
  const olds = read.flatMap(({ old }) => (old === null ? [] : [old]));
  const some = await bytesOf([...staying, ...olds], folders);
  const { fit, reason } = howManyFit(room, some.base, some.added);
  for (const { name } of read.slice(fit)) none.set(name, reason);
  return none;
}

/** Bytes as a person reads them, whole: `512 MB`, `2 GB`. */
function sizeWords(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1024) return `${Math.round(megabytes / 1024)} GB`;
  return megabytes >= 1 ? `${Math.round(megabytes)} MB` : `${bytes} bytes`;
}

/** What a plugin left out for want of room says. */
export function noRoomWords(reason: NoRoom, most: { stored: number; workspaceStored: number }) {
  return reason === 'marketplace'
    ? `Its marketplace holds more than the ${sizeWords(most.stored)} Consola keeps of one, so this plugin was left out.`
    : `This workspace’s private marketplaces hold more than the ${sizeWords(most.workspaceStored)} Consola keeps for one workspace, so this plugin was left out.`;
}

/** The most names the words about a marketplace give of its plugins that were left out. */
const NAMED_MAX = 5;

/** What a marketplace says of the plugins left out of it for want of room, or null for none. */
export function leftOutWords(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const named = names.slice(0, NAMED_MAX).join(', ');
  const more = names.length - NAMED_MAX;
  const which = more > 0 ? `${named} and ${more} more` : named;
  const left = names.length === 1 ? 'one plugin was' : `${names.length} plugins were`;
  return `It holds more than Consola keeps, so ${left} left out or kept at the version stored: ${which}.`;
}
