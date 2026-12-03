import { cutAt, withoutControls } from '../../shared/oneLine';

/**
 * What a CLI's sign-in printed last, kept only to say why it failed.
 *
 * That text can hold the sign-in link, whose query carries the login's secret
 * state, and a code the person is to paste. So only its end is kept, in
 * memory, for as long as the sign-in runs: it is never logged and never
 * leaves main whole. `lastWords` is the one line that may be shown, with
 * every address and every long unbroken token taken out of it.
 */

/** How much of the end is kept: plenty for the line that says why. */
const KEPT_CHARS = 8_192;

/** The longest line shown. */
const WORDS_MAX = 200;

/** Any address, whatever its scheme: a sign-in link is one. */
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/\S*/gi;

/** A long run with no space in it: a token, a code, the rest of a cut address. */
const LONG_TOKEN = /\S{32,}/g;

export class SignInOutput {
  private text = '';
  private cut = false;

  public add(chunk: string): void {
    this.text += chunk;
    if (this.text.length <= KEPT_CHARS) return;
    this.text = this.text.slice(-KEPT_CHARS);
    this.cut = true;
  }

  /** The last line with words in it, safe to show, or '' when there is none. */
  public lastWords(): string {
    const lines = this.text.split(/\r\n|[\n\r\u2028\u2029]/);
    // The first line of a cut text starts in its middle: it may be the rest of an address.
    const whole = this.cut ? lines.slice(1) : lines;
    for (const line of whole.reverse()) {
      const shown = withoutControls(line)
        .replace(ADDRESS, '')
        .replace(LONG_TOKEN, '')
        .replace(/\s+/g, ' ')
        .trim();
      // A line that was only an address, or only its label ("visit:"), says nothing.
      if (/[\p{L}\p{N}]/u.test(shown) && !shown.endsWith(':')) return cutAt(shown, WORDS_MAX);
    }
    return '';
  }
}
