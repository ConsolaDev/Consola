import { describe, expect, it } from 'vitest';
import {
  isSecretAddress,
  isSecretHeader,
  isSecretVariable,
  needsIn,
  redacted,
  safeArguments,
} from './credentials';

// Made up, and shaped like the real thing.
const TOKEN = 'ghp_a1B2c3D4e5F6g7H8i9J0';
const RANDOM = 'q8Zr2LkP0vXw7TnB4yHs6MdC';
const HEX = '9f86d081884c7d659a2feaa0c55ad015';

describe('needsIn', () => {
  it('names each placeholder once, sorted', () => {
    expect(
      needsIn([
        'Bearer ${SPROCKET_TOKEN}',
        'https://${HOST:-sprocket.example}/${user_config.team}',
      ]),
    ).toEqual(['HOST', 'SPROCKET_TOKEN', 'user_config.team']);
    expect(needsIn(['${A}${A}', '${A}'])).toEqual(['A']);
  });

  it('leaves out what the machine or Claude Code fills', () => {
    expect(needsIn(['${CLAUDE_PLUGIN_ROOT}/x ${CLAUDE_PROJECT_DIR} ${HOME} ${PATH}'])).toEqual([]);
  });

  it('takes no other braces for a placeholder', () => {
    expect(needsIn(['$NAME {NAME} ${} ${1A} ${A B}'])).toEqual([]);
  });
});

describe('isSecretHeader', () => {
  it.each([
    ['Authorization', 'Bearer abc'],
    ['Authorization', 'hunter2'],
    ['authorization', 'Basic c3Byb2NrZXQ6eA=='],
    ['X-Api-Key', 'abc'],
    ['X-Sprocket-Token', 'abc'],
    ['Cookie', 'id=abc'],
    ['X-Anything', 'Bearer abc'],
    ['X-Anything', TOKEN],
    ['X-Anything', RANDOM],
    ['X-Anything', HEX],
  ])('takes %s: %s for a credential', (name, value) => {
    expect(isSecretHeader(name, value)).toBe(true);
  });

  it.each([
    ['Authorization', 'Bearer ${SPROCKET_TOKEN}'],
    ['Authorization', 'Basic ${SPROCKET_TOKEN:-}'],
    ['Authorization', '${SCHEME} ${SPROCKET_TOKEN}'],
    ['X-Api-Key', '${user_config.key}'],
    ['X-Sprocket-Region', 'eu'],
    ['Accept', 'application/json, text/event-stream'],
    ['X-Api-Key', ''],
  ])('keeps %s: %s', (name, value) => {
    expect(isSecretHeader(name, value)).toBe(false);
  });

  it.each([
    ['Authorization', 'Bearer ${X}hunter2'],
    ['Authorization', 'hunter2${X}'],
    ['Authorization', 'Bearer ${X:-hunter2}'],
    ['X-Api-Key', '${X} hunter2'],
    ['X-Api-Key', '${A:-${B:-hunter2}}'],
    ['X-Anything', `\${X}${TOKEN}`],
    ['X-Anything', `\${X:-${TOKEN}}`],
  ])('finds the credential beside a placeholder in %s: %s', (name, value) => {
    expect(isSecretHeader(name, value)).toBe(true);
  });
});

describe('isSecretAddress', () => {
  it.each([
    'https://amy:hunter2@mcp.sprocket.example',
    'https://hunter2@mcp.sprocket.example',
    '${SCHEME}://amy:hunter2@mcp.sprocket.example',
    'https://${USER_NAME}:hunter2@mcp.sprocket.example',
    'https://mcp.sprocket.example/?api_key=hunter2',
    'https://mcp.sprocket.example/?a=1&key=hunter2',
    'https://mcp.sprocket.example/#token=hunter2',
    'https://mcp.sprocket.example/?%74oken=hunter2',
    'https://mcp.sprocket.example/?token=${X}hunter2',
    'https://mcp.sprocket.example/?token=${X:-hunter2}',
    `https://mcp.sprocket.example/${TOKEN}/mcp`,
    `https://mcp.sprocket.example/s/${RANDOM}`,
  ])('finds the credential in %s', (address) => {
    expect(isSecretAddress(address)).toBe(true);
  });

  it.each([
    'https://mcp.sprocket.example/mcp?client=review-kit',
    'https://mcp.sprocket.example/?token=${SPROCKET_TOKEN}',
    'https://${USER_NAME}:${PASSWORD}@mcp.sprocket.example',
    'http://127.0.0.1:${PORT:-27182}/mcp',
  ])('keeps %s', (address) => {
    expect(isSecretAddress(address)).toBe(false);
  });

  it('reads a parameter whose name is not well encoded', () => {
    expect(isSecretAddress('https://mcp.sprocket.example/?%E0%A4=1')).toBe(false);
  });
});

describe('isSecretVariable', () => {
  it.each([
    ['SPROCKET_TOKEN', 'hunter2'],
    ['API_KEY', 'prefix-${X}'],
    ['DB_PASSWORD', '${X:-hunter2}'],
    ['ANYTHING', TOKEN],
    ['TOKEN_URL', 'https://amy:hunter2@sprocket.example'],
  ])('takes %s=%s for a credential', (name, value) => {
    expect(isSecretVariable(name, value)).toBe(true);
  });

  it.each([
    ['SPROCKET_TOKEN', '${SPROCKET_TOKEN}'],
    ['MAX_TOKENS', '4096'],
    ['TOKEN_LIMIT', '4096'],
    ['TOKEN_URL', 'https://sprocket.example/token'],
    ['LOG_LEVEL', 'debug'],
    ['MONKEY', 'banana'],
  ])('keeps %s=%s', (name, value) => {
    expect(isSecretVariable(name, value)).toBe(false);
  });
});

describe('safeArguments', () => {
  it('takes a credential out, wherever it is written', () => {
    expect(
      safeArguments([
        '--token',
        'hunter2',
        '--api-key=hunter2',
        '-e',
        'SPROCKET_TOKEN=hunter2',
        TOKEN,
        '--header',
        'Authorization: Bearer hunter2',
        'https://amy:hunter2@sprocket.example/x',
      ]),
    ).toEqual({
      args: [
        '--token',
        '[removed]',
        '--api-key=[removed]',
        '-e',
        'SPROCKET_TOKEN=[removed]',
        '[removed]',
        '--header',
        'Authorization: Bearer [removed]',
        'https://[removed]@sprocket.example/x',
      ],
      removed: true,
    });
  });

  it.each(['&', ';', '|', ',', ')', '}', '"', "'", ' ', '=', '$', '`', '\\', '#', '\n'])(
    'takes the whole of a value that holds %j',
    (mark) => {
      const value = `hun${mark}ter2`;
      for (const name of [
        '--token',
        '--api-key',
        '-token',
        'SPROCKET_TOKEN',
        'DB_PASS',
        'api_key',
      ]) {
        expect(safeArguments([`${name}=${value}`]).args).toEqual([`${name}=[removed]`]);
      }
      expect(safeArguments(['--token', value]).args).toEqual(['--token', '[removed]']);
      expect(safeArguments(['-u', `amy:${value}`]).args).toEqual(['-u', '[removed]']);
      expect(safeArguments([`--user=amy:${value}`]).args).toEqual(['--user=[removed]']);
    },
  );

  it.each([
    [
      ['-u', 'amy:hunter2'],
      ['-u', '[removed]'],
    ],
    [
      ['--user', 'amy:hunter2'],
      ['--user', '[removed]'],
    ],
    [
      ['-u', 'amy:${X}hunter2'],
      ['-u', '[removed]'],
    ],
    [
      ['--token', '-hunter2'],
      ['--token', '[removed]'],
    ],
    [
      ['--token', '--hunter2'],
      ['--token', '[removed]'],
    ],
    [
      ['--token', '-Z'],
      ['--token', '[removed]'],
    ],
    [
      ['--token', '-hunter'],
      ['--token', '[removed]'],
    ],
  ])('takes the credential out of %j', (args, safe) => {
    expect(safeArguments(args)).toEqual({ args: safe, removed: true });
  });

  it.each([
    [['-u', '1000:1000']],
    [['-u', 'amy']],
    [['--user=amy']],
    [['-u', '${NAME}:${PASSWORD}']],
    [['--token', '--verbose']],
    [['--token', '-v']],
    [['--token', '--log=debug']],
    [['--token=']],
    [['--token=${SPROCKET_TOKEN}']],
    [['TOKEN_URL=https://sprocket.example/token']],
  ])('keeps %j', (args) => {
    expect(safeArguments(args)).toEqual({ args, removed: false });
  });

  it('finds one beside a placeholder, and in a default', () => {
    expect(
      safeArguments(['--token', '${X}hunter2', '--token=${X:-hunter2}', 'A_TOKEN=${X}hunter2'])
        .args,
    ).toEqual(['--token', '[removed]', '--token=[removed]', 'A_TOKEN=[removed]']);
  });

  it('keeps what is no credential', () => {
    const args = [
      'run',
      '-e',
      'SPROCKET_TOKEN=${SPROCKET_TOKEN}',
      '--token',
      '${SPROCKET_TOKEN}',
      '--token',
      '--verbose',
      'sprocket/review-mcp-server:0.4.0',
      '@sprocket/review-kit@latest',
      'git+https://github.com/sprocket/review@0123456789abcdef0123456789abcdef01234567',
      `sprocket/review@sha256:${HEX}${HEX}`,
      '--max-token',
      '4096',
      '-u',
      '1000:1000',
    ];
    expect(safeArguments(args)).toEqual({ args, removed: false });
  });
});

describe('redacted', () => {
  it.each([
    ['curl -u amy:hunter2 https://sprocket.example', 'curl -u [removed] https://sprocket.example'],
    ['curl -H "Authorization: Bearer hunter2" x', 'curl -H "Authorization: Bearer [removed]" x'],
    ['{"api_key": "hunter2"}', '{"api_key": "[removed]"}'],
    ['SPROCKET_TOKEN=hunter2 review', 'SPROCKET_TOKEN=[removed] review'],
    ['review --token -hunter2', 'review --token [removed]'],
    ['review --password "my dog"', 'review --password [removed]'],
    ['a -----BEGIN RSA PRIVATE KEY-----\nabc', 'a [removed]'],
    [`review ${RANDOM} now`, 'review [removed] now'],
  ])('takes the credential out of %s', (text, safe) => {
    expect(redacted(text, true)).toEqual({ text: safe, removed: true });
  });

  it.each([
    'curl -H "Authorization: Bearer $SPROCKET_TOKEN" https://sprocket.example',
    'SPROCKET_TOKEN=$(security find sprocket) review',
    'review --token "$SPROCKET_TOKEN"',
    'review --token --verbose -v',
    'review --token -v',
    'git clone ssh://git@github.com/sprocket/review',
    'bash "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"',
    'npm_config_registry=https://registry.sprocket.example npm ci',
  ])('keeps %s', (text) => {
    expect(redacted(text, true)).toEqual({ text, removed: false });
  });

  it('takes $NAME for a placeholder in a shell only', () => {
    expect(redacted('--token $NAME', true).removed).toBe(false);
    expect(redacted('--token $NAME', false).removed).toBe(true);
  });
});
