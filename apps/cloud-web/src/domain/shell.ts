/*
 * The dashboard's shell: the rail of sections down the window's left edge, and the panel beside
 * it that lists the pages of the section open. Every page of the dashboard belongs to one rail
 * section; the factories belong to one too. The address names pages, never a rail section, so a
 * link made before the rail existed, or before a section joined it, still opens its page.
 */

/**
 * The rail's sections, in its order: Agents, then Customize (drawn at the rail's foot). A new one
 * is one id here and one entry in `ui/railSections.tsx`.
 */
export const RAIL_SECTION_IDS = ['agents', 'customize'] as const;

export type RailSectionId = (typeof RAIL_SECTION_IDS)[number];

/** What the dashboard shows: one of its pages, which names its rail section, or a factory's page. */
export type ShellPlace = { kind: 'page'; rail: RailSectionId } | { kind: 'factory' };

/**
 * The rail section that holds `place`: the one a page names, the one that lists the factories
 * for a factory's page, or the first when none does.
 */
export function railSectionOf<Rail extends { id: RailSectionId; factories?: boolean }>(
  rails: readonly [Rail, ...Rail[]],
  place: ShellPlace,
): Rail {
  const found =
    place.kind === 'factory'
      ? rails.find((rail) => rail.factories === true)
      : rails.find((rail) => rail.id === place.rail);
  return found ?? rails[0];
}

/** The pages a rail section holds, in the order they are listed. */
export function pagesOf<Page extends { rail: RailSectionId }>(
  pages: readonly Page[],
  rail: RailSectionId,
): Page[] {
  return pages.filter((page) => page.rail === rail);
}

/*
 * The panel beside the rail. It is shown unless the person hid it, and this browser remembers
 * which (`services/panelStore.ts`). On a narrow window it is never in the way: it opens over the
 * page, and only when asked.
 */

const HIDDEN = 'hidden';
const SHOWN = 'shown';

/** Whether the panel is shown, from what storage holds: shown unless it says hidden. */
export function readPanelText(text: string | null): boolean {
  return text !== HIDDEN;
}

/** What storage keeps for the panel shown or hidden. */
export function panelText(shown: boolean): string {
  return shown ? SHOWN : HIDDEN;
}

/** A key press, as the browser reports it. */
export type KeyPress = {
  readonly key: string;
  readonly code?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat?: boolean;
};

/**
 * Whether a key press shows or hides the panel: ⌘\ or Ctrl+\, as Notion's sidebar. The key is
 * read by where it sits (`Backslash`) or by what it types, so a layout that moves it still has
 * it. It clashes with nothing on the page: the definition's editor binds ⌘B, ⌘I, ⌘E and ⌘\ only
 * with Shift or Alt, and the session's composer binds ⌘1 to ⌘9.
 */
export function isPanelShortcut(press: KeyPress): boolean {
  if (press.repeat) return false;
  if (!(press.metaKey || press.ctrlKey) || press.altKey || press.shiftKey) return false;
  return press.code === 'Backslash' || press.key === '\\';
}

/** What the panel's toggle offers to do. */
export function panelToggleWords(shown: boolean): string {
  return shown ? 'Hide panel' : 'Show panel';
}
