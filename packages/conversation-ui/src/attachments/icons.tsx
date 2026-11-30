/**
 * The attachments' icons, drawn here rather than taken from an icon library (the package depends
 * on the view libraries alone). Each is decoration: the button around it carries its name, so
 * every icon is hidden from a screen reader and drawn in `currentColor`, its button's own colour.
 */
import type { ReactNode } from 'react';

/** An icon `size` pixels square, on a 16-unit grid, hidden from a screen reader. */
function Icon({ children, size = 16 }: { readonly children: ReactNode; readonly size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" height={size} viewBox="0 0 16 16" width={size}>
      {children}
    </svg>
  );
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** A thumbnail's preview: a magnifier with a plus in it. */
export function ZoomInIcon() {
  return (
    <Icon size={18}>
      <path
        {...stroke}
        d="M7 2.75a4.25 4.25 0 1 0 0 8.5 4.25 4.25 0 0 0 0-8.5Z"
        strokeWidth={1.5}
      />
      <path {...stroke} d="m10.1 10.1 3.4 3.4M7 5v4M5 7h4" strokeWidth={1.5} />
    </Icon>
  );
}

/** Remove and Close: a cross. */
export function CrossIcon({ size = 16 }: { readonly size?: number }) {
  return (
    <Icon size={size}>
      <path {...stroke} d="m4 4 8 8M12 4l-8 8" strokeWidth={1.75} />
    </Icon>
  );
}

/** The lightbox's previous image: a chevron pointing left. */
export function ChevronLeftIcon() {
  return (
    <Icon size={24}>
      <path {...stroke} d="M10 3.5 5.5 8l4.5 4.5" strokeWidth={1.5} />
    </Icon>
  );
}

/** The lightbox's next image: a chevron pointing right. */
export function ChevronRightIcon() {
  return (
    <Icon size={24}>
      <path {...stroke} d="M6 3.5 10.5 8 6 12.5" strokeWidth={1.5} />
    </Icon>
  );
}

/** A file that is not an image: a page with its corner folded. */
export function FileIcon() {
  return (
    <Icon size={18}>
      <path
        {...stroke}
        d="M9.25 1.75H4.5A1.25 1.25 0 0 0 3.25 3v10a1.25 1.25 0 0 0 1.25 1.25h7A1.25 1.25 0 0 0 12.75 13V5.25L9.25 1.75Z"
        strokeWidth={1.25}
      />
      <path {...stroke} d="M9.25 1.75v3.5h3.5" strokeWidth={1.25} />
    </Icon>
  );
}
