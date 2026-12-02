import type { ReactNode } from 'react';
import './FactsList.css';

/** A fact: what it is, then the value. `wide` takes the whole row: an address, a path. */
export type Fact = { label: string; value: ReactNode; wide?: boolean };

/** Facts as small labels over their values, in columns as there is room for. */
export function FactsList({ facts }: { facts: readonly Fact[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="detail-facts">
      {facts.map(({ label, value, wide }) => (
        <div key={label} data-wide={wide || undefined}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
