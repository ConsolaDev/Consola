/*
 * How much one plugin marketplace may hold (CON-268), for the two parts that keep one: the public
 * plugin catalog (`catalog`) and `company`, for a workspace's private ones. Counted as a sync is
 * saved, in its transaction. Plain TypeScript, no I/O.
 */

/** A stored folder, by a key of its own, and the bytes of its texts. */
export type Held = { key: string; bytes: number };

/** Why a plugin was left out: its marketplace is full, or its workspace is. */
export type NoRoom = 'marketplace' | 'workspace';

/** Folders, each counted once however many entries lead to it. */
function tally(start: readonly Held[]) {
  const held = new Map<string, { bytes: number; times: number }>();
  let total = 0;
  const add = ({ key, bytes }: Held) => {
    const known = held.get(key);
    if (known) known.times += 1;
    else {
      held.set(key, { bytes, times: 1 });
      total += bytes;
    }
  };
  const remove = ({ key }: Held) => {
    const known = held.get(key);
    if (!known) return;
    known.times -= 1;
    if (known.times > 0) return;
    held.delete(key);
    total -= known.bytes;
  };
  for (const each of start) add(each);
  return { add, remove, total: () => total };
}

/**
 * Which of the plugins a sync read have no room, by name. `staying` is what its other entries hold.
 * Each plugin read takes the place of what its own row holds (`old`), or leaves that where it is
 * when there is no room: so what is held never grows past `most`, and never stops working for it.
 * With `workspace`, the same is held to what the workspace's other private marketplaces and its
 * installs hold (`used`, and this marketplace's own installs, `pinned`).
 */
export function withoutRoom(given: {
  staying: readonly Held[];
  read: ReadonlyArray<{ name: string; folder: Held; old: Held | null }>;
  most: number;
  workspace?: { most: number; used: number; pinned: readonly Held[] };
}): Map<string, NoRoom> {
  const { staying, read, most, workspace } = given;
  const olds = read.flatMap(({ old }) => (old ? [old] : []));
  const own = tally([...staying, ...olds]);
  const all = tally([...staying, ...olds, ...(workspace?.pinned ?? [])]);
  const none = new Map<string, NoRoom>();
  for (const { name, folder, old } of read) {
    const before = { own: own.total(), all: all.total() };
    for (const each of [own, all]) {
      if (old) each.remove(old);
      each.add(folder);
    }
    const grewPast = (now: number, was: number, limit: number) => now > limit && now > was;
    const isFull = grewPast(own.total(), before.own, most);
    const isWorkspaceFull =
      workspace !== undefined &&
      grewPast(workspace.used + all.total(), workspace.used + before.all, workspace.most);
    if (!isFull && !isWorkspaceFull) continue;
    none.set(name, isFull ? 'marketplace' : 'workspace');
    for (const each of [own, all]) {
      each.remove(folder);
      if (old) each.add(old);
    }
  }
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
