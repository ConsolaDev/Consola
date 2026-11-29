/**
 * A button that does nothing for now (its command is on its way, or it has nothing to send): it
 * says so with `aria-disabled`, and looks so through Radix Themes' own `data-disabled` styles, but
 * it is never `disabled`, which would drop the keyboard off it to the page. Its handler checks
 * again and sends nothing.
 */
export const unavailable = (
  off: boolean,
): { readonly 'aria-disabled': boolean; readonly 'data-disabled'?: '' } =>
  off ? { 'aria-disabled': true, 'data-disabled': '' } : { 'aria-disabled': false };
