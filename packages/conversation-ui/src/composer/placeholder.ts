/**
 * What the message box says while it is empty, in t3's words: what it is for, then the menus the
 * app offers there, each by the word that opens it ("Ask anything. @ files, $ skills, / commands").
 * It names only a menu that opens: no menus at all where the app hands none in (an ended session,
 * the website's demo), and no `@` without the app's file search. While a turn runs, a message
 * waits for it, and the box says so first.
 */

/** What the box is for, with no turn running. */
export const ASK_ANYTHING = 'Ask anything';

/** What the box is for while a turn runs: a message waits until it ends. */
export const QUEUE_FOR_AFTER_TURN = 'Queue a message for after this turn';

/** What decides the placeholder: whether a turn runs, and which menus open in the box. */
export interface PlaceholderFacts {
  readonly running: boolean;
  /** The app handed the composer its menus: `/` and `$` open. */
  readonly menus: boolean;
  /** The app handed in a file search: `@` opens too. */
  readonly files: boolean;
}

/** The box's placeholder: what it is for, then the words that open its menus, as t3 writes them. */
export function composerPlaceholder({ running, menus, files }: PlaceholderFacts): string {
  const purpose = running ? QUEUE_FOR_AFTER_TURN : ASK_ANYTHING;
  if (!menus) return purpose;
  const words = [...(files ? ['@ files'] : []), '$ skills', '/ commands'];
  return `${purpose}. ${words.join(', ')}`;
}
