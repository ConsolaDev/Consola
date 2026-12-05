import { matchIn } from '../domain/factoryPicker';

/**
 * `text` with the part that matches what was typed marked (`matchIn`), as the picker and the
 * Factories page find a factory by its name. Nothing typed, or no match, is the text alone.
 */
export function Highlighted({ text, query }: { text: string; query: string }) {
  const match = matchIn(text, query);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.start)}
      <mark className="match">{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  );
}
