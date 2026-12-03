/**
 * Code as text, for the caller's own `<pre>` or `<code>`. Plain here: the text branch's file of
 * the same name and signature colours it once its highlighter has loaded.
 */

export interface CodeTokensProps {
  /** The code, drawn exactly as it is. */
  readonly code: string;
  /** Its language, by any name people write for it (`json`, `shellscript`); plain without. */
  readonly language?: string | null | undefined;
}

export function CodeTokens({ code }: CodeTokensProps) {
  return code;
}
