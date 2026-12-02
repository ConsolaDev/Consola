import { describe, expect, it } from 'vite-plus/test';
import { oneLineWithoutSecrets, secretsOfRun, withoutSecrets } from './runSecrets.ts';

const TOKEN = `SprocketRelay${'k'.repeat(51)}`;
const OTHER = `SprocketOther${'j'.repeat(51)}`;
const secrets = [TOKEN, OTHER];

describe('withoutSecrets', () => {
  it('takes out every token, wherever it is', () => {
    expect(withoutSecrets(`${TOKEN} then ${OTHER}, ${TOKEN}${OTHER}`, secrets)).toBe(
      '[redacted] then [redacted], [redacted][redacted]',
    );
  });

  it.each([4, 10, 30, 63])(
    'takes out the first %i letters of a token where text was cut',
    (kept) => {
      const start = TOKEN.slice(0, kept);
      expect(withoutSecrets(`Bearer ${start}`, secrets)).toBe('Bearer [redacted]');
      expect(withoutSecrets(`Bearer ${start}…`, secrets)).toBe('Bearer [redacted]…');
      expect(withoutSecrets(`one ${start}… two ${start}… three`, secrets)).toBe(
        'one [redacted]… two [redacted]… three',
      );
    },
  );

  it('leaves text with no token as it is', () => {
    const text = 'Two findings… and a third.';
    expect(withoutSecrets(text, secrets)).toBe(text);
    expect(withoutSecrets(text, [])).toBe(text);
  });
});

describe('oneLineWithoutSecrets', () => {
  it('folds the whitespace around a token without letting any of it through', () => {
    const said = oneLineWithoutSecrets(
      ` Bearer\n${TOKEN}\n\twas refused: ${OTHER.slice(0, 20)}…\n`,
      secrets,
    );
    expect(said).toBe('Bearer [redacted] was refused: [redacted]…');
  });
});

describe('secretsOfRun', () => {
  it("is every agent's relay token, and none for a run with no relay", () => {
    const agents = secrets.map((token, at) => ({ agent: `a-${at}`, token, servers: ['tracker'] }));
    expect(secretsOfRun({ relay: { url: 'https://relay.sprocket.dev', agents } })).toEqual(secrets);
    expect(secretsOfRun({})).toEqual([]);
  });
});
