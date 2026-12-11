import { RELAY_TOKEN_LENGTH } from '@consola/runner-protocol';

/**
 * A made-up session relay token in the shape of cloud-api's (`RELAY_TOKEN_LENGTH` base64url
 * characters, `isRelayToken`). Never a real token. `label` makes each one distinct and stays
 * readable in its prefix, so a failing test says which token it saw.
 */
export function madeUpRelayToken(label: string): string {
  const safe = label.replaceAll(/[^A-Za-z0-9_-]/g, '_');
  const head = `relay_${safe}_`;
  const pad = 'FakeRelayTokenForConsolaTests-0123456789_'.repeat(2);
  return `${head}${pad}`.slice(0, RELAY_TOKEN_LENGTH);
}
