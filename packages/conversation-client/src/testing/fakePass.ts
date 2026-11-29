/**
 * A pass shaped as the API signs one (a compact JWS whose payload holds the protocol's claims),
 * with a signature no host would take: the client reads `iat` and `exp` to time a renewal and
 * checks nothing else, so a test that never reaches a real host needs no key.
 */
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Ref from 'effect/Ref';
import * as Base64Url from 'effect/encoding/Base64Url';

const encodeJson = (value: unknown) =>
  Base64Url.encode(new TextEncoder().encode(JSON.stringify(value)));

export const fakePass = (input: {
  readonly serial: number;
  readonly issuedAtSeconds: number;
  readonly lifetimeSeconds: number;
}): string =>
  [
    encodeJson({ alg: 'EdDSA', typ: 'consola-session-pass' }),
    encodeJson({
      aud: 'consola-session-host',
      sub: 'person-sprocket-1',
      ws: 'workspace-sprocket',
      sid: 'session-sprocket',
      iat: input.issuedAtSeconds,
      exp: input.issuedAtSeconds + input.lifetimeSeconds,
    }),
    `signature-${input.serial}-of-sprocket-catalog-portal`,
  ].join('.');

/**
 * An app's provider that signs a new pass of `lifetimeSeconds` each time it is asked, issued at
 * the clock's now, and writes each one down in `issued`.
 */
export const fakePassProvider = Effect.fn('fakePassProvider')(function* (
  issued: Ref.Ref<Array<string>>,
  lifetimeSeconds: number,
) {
  const now = yield* Clock.currentTimeMillis;
  const serial = (yield* Ref.get(issued)).length + 1;
  const pass = fakePass({ serial, issuedAtSeconds: Math.floor(now / 1000), lifetimeSeconds });
  yield* Ref.update(issued, (passes) => [...passes, pass]);
  return pass;
});
