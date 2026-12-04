import { webAddress } from './imagePolicy.ts';

/**
 * The host a link names after its text, so it says where it goes: null when the text is itself
 * an address on the same host, the link's host otherwise. The text is parsed, never searched:
 * `[https://github.com/?evil.test](https://evil.test)` names `evil.test`.
 */
export function linkHostHint(label: string, href: string): string | null {
  const target = webAddress(href);
  if (target === null) return null;
  const shown = webAddress(label);
  return shown !== null && shown.host === target.host ? null : target.host;
}

/** Whether a link's address is one the view draws as a link: written out in full, or an email. */
export const isLiveAddress = (href: string): boolean =>
  webAddress(href) !== null || /^mailto:/iu.test(href.trim());
