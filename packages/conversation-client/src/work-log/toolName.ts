/** Whether `label` is a tool's own name in words: `lookup ticket` for `mcp__sprocket__lookup_ticket`. */
function isNameInWords(label: string, toolName: string): boolean {
  if (!/^\p{Ll}[\p{L}\p{N} ]*$/u.test(label)) return false;
  const name = toolName.split(/__|[./]/u).at(-1) ?? '';
  const letters = (text: string) => text.replaceAll(/[\s_-]/gu, '').toLowerCase();
  return letters(label) === letters(name);
}

/** A label made of a tool's name in words starts as a sentence does. Any other is left as it is. */
export function toolNameLabel(label: string, toolName: string | null | undefined): string {
  return isNameInWords(label, toolName ?? '')
    ? label.charAt(0).toUpperCase() + label.slice(1)
    : label;
}
