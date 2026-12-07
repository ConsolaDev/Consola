import { Star } from 'lucide-react';
import { useState } from 'react';
import type { NamedFactory } from '../domain/dashboardPlace';
import { starLabel, starTip } from '../domain/factoryMessages';

/**
 * A factory's star: a toggle named for the factory (`aria-pressed` says whether it is starred),
 * whose tip says what a press does. It shows filled while the factory is starred; unstarred, it
 * shows only while its place is pointed at or holds the keyboard (`.star-button`'s styles, set by
 * where it sits). Starring it pops it once, never as it is first drawn starred.
 *
 * It is never inside another control: where it sits beside a row's link or the picker's trigger,
 * it is their sibling, laid over their end.
 */
export function StarButton({
  factory,
  starred,
  onStar,
  className,
}: {
  factory: NamedFactory;
  starred: boolean;
  onStar: (factory: NamedFactory, starred: boolean) => void;
  className?: string;
}) {
  const [popped, setPopped] = useState(false);
  return (
    <button
      type="button"
      className={className ? `star-button ${className}` : 'star-button'}
      aria-pressed={starred}
      aria-label={starLabel(factory.name)}
      title={starTip(starred)}
      data-popped={popped || undefined}
      onClick={() => {
        setPopped(!starred);
        onStar(factory, !starred);
      }}
      onAnimationEnd={() => setPopped(false)}
    >
      <Star size={14} aria-hidden="true" fill={starred ? 'currentColor' : 'none'} />
    </button>
  );
}
