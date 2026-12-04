/**
 * Marks which edges of a box that scrolls cut something off (`data-cut-above`, `data-cut-below`),
 * so each fades there. For a `ref`: it answers the way to stop.
 */
export function cutEdges(element: HTMLElement | null): (() => void) | undefined {
  if (element === null) return undefined;
  const mark = () => {
    const { scrollTop, scrollHeight, clientHeight } = element;
    element.toggleAttribute('data-cut-above', scrollTop > 1);
    element.toggleAttribute('data-cut-below', scrollHeight - scrollTop - clientHeight > 1);
  };
  mark();
  element.addEventListener('scroll', mark, { passive: true });
  const size = new ResizeObserver(mark);
  size.observe(element);
  const words = new MutationObserver(mark);
  words.observe(element, { childList: true, characterData: true, subtree: true });
  return () => {
    element.removeEventListener('scroll', mark);
    size.disconnect();
    words.disconnect();
  };
}
