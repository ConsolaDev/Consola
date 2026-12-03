import { Puzzle } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Brand } from '../domain/brands';
import { letterOf, tintOf } from '../domain/brands';
import { BrandMark } from './BrandMark';
import { BRAND_MARKS } from './brandMarks';
import './BrandTile.css';

/**
 * The square a plugin, a source of them or an MCP server wears: its vendor's logo when `brand` says
 * whose it is (`brandOf`, `brandOfAddress` or `brandOfRepository`, never a name), else its name's
 * first letter on a quiet tint that name always gets. It is decoration: the name is beside it.
 */
export function BrandTile({
  brand,
  name,
  size = 36,
}: {
  brand: Brand | null;
  name: string;
  /** Its side: 36 in a row, 44 at the head of a drawer or a page. */
  size?: number;
}) {
  const style: CSSProperties & { '--tile': string } = { '--tile': `${size}px` };
  if (brand?.id === 'consola') {
    return (
      <span className="brand-tile" style={style} aria-hidden="true">
        <BrandMark />
      </span>
    );
  }
  const mark = brand === null ? undefined : BRAND_MARKS[brand.id];
  if (mark !== undefined) {
    const colour: CSSProperties & { '--brand'?: string } =
      mark.colour === null ? {} : { '--brand': mark.colour };
    return (
      <span className="brand-tile" style={style} aria-hidden="true">
        <svg
          className={mark.colour === null ? undefined : 'brand-tile-coloured'}
          style={colour}
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path fill="currentColor" d={mark.path} />
        </svg>
      </span>
    );
  }
  const letter = letterOf(name);
  return (
    <span className="brand-tile" data-tint={tintOf(name)} style={style} aria-hidden="true">
      {letter ?? <Puzzle />}
    </span>
  );
}
