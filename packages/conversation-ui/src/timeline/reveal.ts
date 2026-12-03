/**
 * Brings what the person just opened into sight: a line at the end of the view opens below it,
 * where nothing would show. It scrolls only after their own press, only as far as what opened fits
 * under its line, and stops as soon as they scroll or press again, on what stands beside the list
 * too: the position rail takes the view elsewhere.
 */

/** How long after the press what opened may still grow, as its words are read. */
const GROWS_FOR_MS = 1500;
/** Room left under it, in pixels. */
const ROOM_PX = 8;
/** What says the person moves the view themselves. */
const MOVES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * The last of what `line` opened in `body`. A line that stands among the rows it opens (a group's
 * heading) marks them, since the others were there before.
 */
function lastOpened(line: Element, body: Element): Element | null {
  if (!body.contains(line)) return body;
  return [...body.querySelectorAll(':scope > [data-folds]')].at(-1) ?? null;
}

/** Moves `scroller` so what opened shows to its `last`, as far as it fits with `line` in sight. */
function bringIntoSight(scroller: HTMLElement, line: Element, last: Element): void {
  const view = scroller.getBoundingClientRect();
  const under = last.getBoundingClientRect().bottom + ROOM_PX - view.bottom;
  const over = line.getBoundingClientRect().top - view.top;
  const by = Math.min(under, over);
  if (by > 0) scroller.scrollTop += by;
}

/**
 * Follows the presses in `scroller` that open something, until a move in `frame`, which holds it.
 * Answers the way to stop.
 */
export function revealOpened(scroller: HTMLElement, frame: HTMLElement): () => void {
  let stop = () => {};
  const stopped = () => stop();

  const follow = (line: Element) => {
    const id = line.getAttribute('aria-controls');
    const body = id === null ? null : scroller.querySelector(`#${CSS.escape(id)}`);
    // Told once: a row that comes later is not what the press opened.
    const last = body === null ? null : lastOpened(line, body);
    if (last === null) return;
    const observer = new ResizeObserver(() => bringIntoSight(scroller, line, last));
    observer.observe(last);
    const timer = setTimeout(stopped, GROWS_FOR_MS);
    stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      stop = () => {};
    };
  };

  const onClick = ({ target }: MouseEvent) => {
    stop();
    if (!(target instanceof Element)) return;
    const line = target.closest('button[aria-expanded="false"]');
    if (line === null || !scroller.contains(line)) return;
    // It is drawn by the next frame.
    const drawn = requestAnimationFrame(() => follow(line));
    stop = () => cancelAnimationFrame(drawn);
  };

  frame.addEventListener('click', onClick);
  for (const move of MOVES) frame.addEventListener(move, stopped, { passive: true });
  return () => {
    stop();
    frame.removeEventListener('click', onClick);
    for (const move of MOVES) frame.removeEventListener(move, stopped);
  };
}
