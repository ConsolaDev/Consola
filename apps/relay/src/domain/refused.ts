/** Why the relay refused a connection out, before it was made or while its answer came. */
export const REFUSAL_REASONS = [
  'not_https',
  'private_address',
  'redirect',
  'too_large',
  'timeout',
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/**
 * The words of each refusal. Fixed text: none quotes an address, a header or anything a server
 * sent, so a refusal can be logged or passed on as it is.
 */
const WORDS: Record<RefusalReason, string> = {
  not_https: 'The server’s address must start with https://.',
  private_address:
    'The server’s address is not on the public internet, and the relay reaches nothing else.',
  redirect:
    'The server answered with a redirect, which the relay never follows. Connect it by the address it redirects to.',
  too_large: 'The server’s answer is larger than the relay takes.',
  timeout: 'The server did not answer in time.',
};

/** A connection out the relay's guard refused, and why. */
export class Refused extends Error {
  readonly reason: RefusalReason;

  constructor(reason: RefusalReason) {
    super(WORDS[reason]);
    this.name = 'Refused';
    this.reason = reason;
  }
}
