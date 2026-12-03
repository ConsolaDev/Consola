/*
 * How much plugin marketplaces may make Consola keep (CON-268), for the two parts that keep them: the
 * public plugin catalog (`catalog`) and `company`, for a workspace's private ones. One rule says
 * which folders are kept (`keptOf`), and a sync's downloads, its save and every cleanup ask it, so no
 * two can disagree. Plain TypeScript, no I/O.
 *
 * What counts against a public marketplace is every folder its list makes the catalog keep. What
 * counts against a workspace is every folder its private marketplaces and its installs make Consola
 * keep, wherever it is stored. Each folder counts once, however many name it.
 */

/** A stored folder, by a key of its own, and the bytes of its texts. */
export type Held = { key: string; bytes: number };

/** Who names a folder: an install or a ready entry, which keep it, or a refused entry, which does not. */
export type Naming = Held & { keeps: boolean };

/** Which folders are kept. */
export type Kept = {
  /** The folders an install or a ready entry names: they stay. */
  kept: ReadonlyMap<string, number>;
  /** The folders only refused entries name: their files are to be dropped, and count until then. */
  pending: ReadonlyMap<string, number>;
  /** Of both together. */
  bytes: number;
};

/** The one rule: what these entries and installs make Consola keep, each folder once. */
export function keptOf(namings: Iterable<Naming>): Kept {
  const kept = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const { key, bytes, keeps } of namings) {
    if (keeps) {
      kept.set(key, Math.max(bytes, kept.get(key) ?? 0));
      pending.delete(key);
    } else if (!kept.has(key) && bytes > 0) {
      pending.set(key, Math.max(bytes, pending.get(key) ?? 0));
    }
  }
  let bytes = 0;
  for (const each of kept.values()) bytes += each;
  for (const each of pending.values()) bytes += each;
  return { kept, pending, bytes };
}

/** Why a plugin was left out: its marketplace is full, or its workspace is. */
export type NoRoom = 'marketplace' | 'workspace';

/** One limit: what it may hold, and what counts against it whatever becomes of the plugins read. */
export type Room = { reason: NoRoom; most: number; staying: readonly Naming[] };

/** A plugin a sync read, and what its stored row keeps, when that row may stay in its place. */
export type ReadPlugin = { name: string; folder: Held; old: Held | null };

const keeps = (held: Held): Naming => ({ ...held, keeps: true });

/**
 * Which of the plugins a sync read have no room, by name: the one way both stores' saves ask. Each
 * takes the place of what its stored row keeps, or leaves it there when that makes a limit's whole
 * grow past what it may hold. So nothing grows past a limit, and nothing stored stops working for it.
 */
export function withoutRoom(
  rooms: readonly Room[],
  read: readonly ReadPlugin[],
): Map<string, NoRoom> {
  const none = new Map<string, NoRoom>();
  // All of them in place of their stored versions, as nearly always.
  const all = read.map(({ folder }) => keeps(folder));
  if (rooms.every(({ most, staying }) => keptOf([...staying, ...all]).bytes <= most)) return none;

  const tallies = rooms.map((room) => ({ ...room, tally: tallyOf(room.staying) }));
  for (const { tally } of tallies) for (const { old } of read) if (old) tally.add(old);
  for (const { name, folder, old } of read) {
    const before = tallies.map(({ tally }) => tally.bytes());
    for (const { tally } of tallies) {
      if (old) tally.remove(old);
      tally.add(folder);
    }
    const full = tallies.find(
      ({ tally, most }, index) => tally.bytes() > most && tally.bytes() > (before[index] ?? 0),
    );
    if (!full) continue;
    none.set(name, full.reason);
    for (const { tally } of tallies) {
      tally.remove(folder);
      if (old) tally.add(old);
    }
  }
  return none;
}

/** The same rule counted as plugins are added and taken away, so each is asked of in one step. */
function tallyOf(staying: readonly Naming[]) {
  const { kept, pending } = keptOf(staying);
  const times = new Map<string, { bytes: number; by: number }>();
  for (const [key, bytes] of [...kept, ...pending]) times.set(key, { bytes, by: 1 });
  let total = 0;
  for (const { bytes } of times.values()) total += bytes;
  return {
    add({ key, bytes }: Held) {
      const held = times.get(key);
      if (held) held.by += 1;
      else {
        times.set(key, { bytes, by: 1 });
        total += bytes;
      }
    },
    remove({ key }: Held) {
      const held = times.get(key);
      if (!held) return;
      held.by -= 1;
      if (held.by > 0) return;
      times.delete(key);
      total -= held.bytes;
    },
    bytes: () => total,
  };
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
    ? `Its list holds more than the ${sizeWords(most.stored)} Consola keeps of one, so this plugin was left out.`
    : `This workspace’s private sources hold more than the ${sizeWords(most.workspaceStored)} Consola keeps for one workspace, so this plugin was left out.`;
}

/** The most names the words about a marketplace give of its plugins that were left out. */
const NAMED_MAX = 5;

/**
 * What a marketplace says of the plugins left out of it for want of room, or null for none. One that
 * workspaces share (`isShared`) names none: its syncs read what some workspace installed.
 */
export function leftOutWords(names: readonly string[], isShared = false): string | null {
  if (names.length === 0) return null;
  const named = names.slice(0, NAMED_MAX).join(', ');
  const more = names.length - NAMED_MAX;
  const which = isShared ? '' : `: ${more > 0 ? `${named} and ${more} more` : named}`;
  const left = names.length === 1 ? 'one plugin was' : `${names.length} plugins were`;
  return `It holds more than Consola keeps, so ${left} left out or kept at the version stored${which}.`;
}
