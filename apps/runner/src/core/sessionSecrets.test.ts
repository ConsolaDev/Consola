import { REDACTED } from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import { JsonScrubber, scrubSecrets, StderrTail } from './runnerDecisions.ts';
import { makeSessionSecrets } from './sessionSecrets.ts';

const OWN = 'e2b_sprocket_0123456789';
const KEY = 'sk-ant-sprocketModelKey0123';
const TOKEN = 'ghp_sprocketSessionToken/0123 4567';

describe('makeSessionSecrets', () => {
  it('holds the runner’s own, the empty ones left out', () => {
    expect(makeSessionSecrets([OWN, '']).values()).toEqual([OWN]);
  });

  it('scrubs a value added, and its URL-encoded form, until the session is forgotten', () => {
    const secrets = makeSessionSecrets([OWN]);
    secrets.add('session-sprocket-1', [KEY, TOKEN]);
    const text = `key ${KEY} token ${TOKEN} encoded ${encodeURIComponent(TOKEN)} own ${OWN}`;
    expect(scrubSecrets(text, secrets.values())).toBe(
      `key ${REDACTED} token ${REDACTED} encoded ${REDACTED} own ${REDACTED}`,
    );
    secrets.forget('session-sprocket-1');
    expect(scrubSecrets(text, secrets.values())).toBe(
      `key ${KEY} token ${TOKEN} encoded ${encodeURIComponent(TOKEN)} own ${REDACTED}`,
    );
  });

  it('moves its version on each change, and only then', () => {
    const secrets = makeSessionSecrets([OWN]);
    const first = secrets.version();
    secrets.add('s1', [KEY]);
    const second = secrets.version();
    expect(second).not.toBe(first);
    secrets.add('s1', [KEY]);
    secrets.add('s1', ['']);
    expect(secrets.version()).toBe(second);
    secrets.forget('unknown');
    expect(secrets.version()).toBe(second);
    secrets.forget('s1');
    expect(secrets.version()).not.toBe(second);
  });

  it('keeps a value another session still holds, and never forgets the runner’s own', () => {
    const secrets = makeSessionSecrets([OWN]);
    secrets.add('s1', [KEY]);
    secrets.add('s2', [KEY]);
    secrets.forget('s1');
    expect(secrets.values()).toContain(KEY);
    secrets.forget('s2');
    secrets.forget('s2');
    expect(secrets.values()).toEqual([OWN]);
  });

  it('keeps a rotated token’s old value scrubbed while the session is held', () => {
    const secrets = makeSessionSecrets([]);
    secrets.add('s1', ['ghp_old0123456789']);
    secrets.add('s1', ['ghp_new0123456789']);
    expect(scrubSecrets('ghp_old0123456789 ghp_new0123456789', secrets.values())).toBe(
      `${REDACTED} ${REDACTED}`,
    );
  });

  it('is what a JsonScrubber and a StderrTail follow as the set changes', () => {
    const secrets = makeSessionSecrets([]);
    const scrubber = new JsonScrubber(secrets);
    const tail = new StderrTail(secrets);
    expect(scrubber.scrub({ note: KEY })).toEqual({ note: KEY });
    secrets.add('s1', [KEY]);
    expect(scrubber.scrub({ note: KEY, [KEY]: 1 })).toEqual({ note: REDACTED, [REDACTED]: 1 });
    expect(scrubber.mayHold(JSON.stringify({ note: KEY }))).toBe(true);
    expect(scrubber.reach).toBe(KEY.length - 1);
    tail.push(`failed with ${KEY}\n`);
    expect(tail.lastLine()).toBe(`failed with ${REDACTED}`);
    secrets.forget('s1');
    expect(scrubber.scrub({ note: KEY })).toEqual({ note: KEY });
    expect(scrubber.mayHold(JSON.stringify({ note: KEY }))).toBe(false);
  });
});
