import { CircleDashed, CircleHelp, Minus, TriangleAlert } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Factory } from '../domain/factories';
import type { ReadinessItem } from '../domain/factoryOnboarding';
import {
  finishWords,
  READY_LIST_LABEL,
  readyLede,
  readyTitle,
} from '../domain/factoryOnboardingMessages';
import { finishAddress } from '../domain/factoryOnboardingView';
import { DrawnCheck } from './FactoryOnboardingParts';
import { FactoryTile } from './FactoryTile';

/** How long apart the checklist's lines arrive, and their checks draw. */
const STAGGER_MS = 140;

/** A line's mark: drawn when it is done, a warning when it is missing, quiet otherwise. */
function Mark({ item, index }: { item: ReadinessItem; index: number }) {
  if (item.missing) return <TriangleAlert size={16} aria-hidden="true" className="fo-ready-warn" />;
  if (item.state === 'connected' || item.state === 'set') {
    return <DrawnCheck size={16} delay={200 + index * STAGGER_MS} />;
  }
  if (item.state === 'not-needed') return <Minus size={16} aria-hidden="true" />;
  if (item.state === 'unknown') return <CircleHelp size={16} aria-hidden="true" />;
  return <CircleDashed size={16} aria-hidden="true" />;
}

/**
 * The factory made: its real tile pops in, and a checklist says what it has, each line done,
 * skipped with where to finish it, or missing (what it cannot work without) in the warning colour.
 * Finishing a line closes the dialog onto the page where it is finished.
 */
export function ReadyStep({
  headingId,
  factory,
  items,
  missingRequired,
  fillWords,
  onFinish,
}: {
  headingId: string;
  factory: Factory;
  items: readonly ReadinessItem[];
  missingRequired: boolean;
  /** Why its files were not saved, when they were not: the factory is made all the same. */
  fillWords: string | null;
  onFinish: (address: string) => void;
}) {
  return (
    <>
      <span className="fo-ready-tile">
        <FactoryTile factory={factory} size={52} />
      </span>
      <h2 id={headingId} className="fo-title">
        {readyTitle(factory.name)}
      </h2>
      <p className="fo-lede">{readyLede(missingRequired)}</p>
      {fillWords && <p className="fo-note">{fillWords}</p>}
      <ul className="fo-ready-list" aria-label={READY_LIST_LABEL}>
        {items.map((item, index) => {
          const address = finishAddress(item, factory.id);
          const style: CSSProperties & { '--fo-delay': string } = {
            '--fo-delay': `${120 + index * STAGGER_MS}ms`,
          };
          return (
            <li
              key={item.id}
              className="fo-ready-item"
              data-missing={item.missing ? '' : undefined}
              data-state={item.state}
              style={style}
            >
              <span className="fo-ready-mark">
                <Mark item={item} index={index} />
              </span>
              <span className="fo-ready-text">
                <span className="fo-ready-label">{item.label}</span>
                <span className="fo-ready-words">{item.words}</span>
              </span>
              {address !== null && (
                <button type="button" className="fo-link" onClick={() => onFinish(address)}>
                  {finishWords(item)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
