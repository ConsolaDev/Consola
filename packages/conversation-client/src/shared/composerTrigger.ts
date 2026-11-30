/**
 * The composer's own commands, as the whole message: t3's `isClearComposerCommand` and
 * `parseSideChatCommand`, from `shared`'s `composerTrigger.ts`, copied; the rest of that file
 * finds the trigger under the composer's caret, which a view does with its editor.
 */

export function isClearComposerCommand(text: string): boolean {
  return /^\/clear\s*$/i.test(text.trim());
}

/** `/side [prompt]`, or its alias `/btw [prompt]`, as the whole message. */
export function parseSideChatCommand(text: string): { prompt: string } | null {
  const match = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? { prompt: match[1]?.trim() ?? '' } : null;
}
