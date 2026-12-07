import { describe, expect, it } from 'vitest';
import {
  browserPartitionFor,
  isAllowedPageUrl,
  isLoopbackHost,
  linkTargetFor,
  resolveAddressInput,
} from './browser';

describe('browserPartitionFor', () => {
  it('names one persistent partition per workspace', () => {
    expect(browserPartitionFor('w1')).toBe('persist:consola-browser-w1');
  });
});

describe('isLoopbackHost', () => {
  it.each([
    'localhost',
    'LOCALHOST',
    'app.localhost',
    '127.0.0.1',
    '127.9.8.7',
    '::1',
    '[::1]',
    '0.0.0.0',
  ])('treats %s as loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['example.com', 'localhost.example.com', '128.0.0.1', '127.0.0.256', '192.168.1.1', ''])(
    'does not treat %s as loopback',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    },
  );
});

describe('isAllowedPageUrl', () => {
  it('allows only parseable http and https URLs', () => {
    expect(isAllowedPageUrl('http://localhost:3000/')).toBe(true);
    expect(isAllowedPageUrl('https://example.com')).toBe(true);
    expect(isAllowedPageUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedPageUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedPageUrl('data:text/html,hi')).toBe(false);
    expect(isAllowedPageUrl('about:blank')).toBe(false);
    expect(isAllowedPageUrl('chrome://settings')).toBe(false);
    expect(isAllowedPageUrl('devtools://devtools/x')).toBe(false);
    expect(isAllowedPageUrl('not a url')).toBe(false);
    expect(isAllowedPageUrl('')).toBe(false);
  });
});

describe('resolveAddressInput', () => {
  it('opens localhost over http, as typed', () => {
    expect(resolveAddressInput('localhost:3000')).toEqual({
      kind: 'url',
      url: 'http://localhost:3000/',
    });
  });

  it('defaults a dotted host to https', () => {
    expect(resolveAddressInput('example.com')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
  });

  it('opens an IP with a port and path over http', () => {
    expect(resolveAddressInput('127.0.0.1:8080/x')).toEqual({
      kind: 'url',
      url: 'http://127.0.0.1:8080/x',
    });
  });

  it('opens a bracketed IPv6 loopback with a port', () => {
    expect(resolveAddressInput('[::1]:5173')).toEqual({
      kind: 'url',
      url: 'http://[::1]:5173/',
    });
  });

  it('opens a non-loopback host:port over https', () => {
    expect(resolveAddressInput('myhost:8443')).toEqual({
      kind: 'url',
      url: 'https://myhost:8443/',
    });
  });

  it('keeps an explicit scheme, whatever its case', () => {
    expect(resolveAddressInput('HTTPS://Example.com')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
    expect(resolveAddressInput('http://example.com/a?b=1')).toEqual({
      kind: 'url',
      url: 'http://example.com/a?b=1',
    });
  });

  it('trims the input', () => {
    expect(resolveAddressInput('  example.com  ')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
  });

  it('searches DuckDuckGo for words with a space', () => {
    expect(resolveAddressInput('foo bar')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=foo%20bar',
    });
  });

  it('searches for a single word with no dot and no colon', () => {
    expect(resolveAddressInput('foo')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=foo',
    });
  });

  it('searches for text that merely contains an address', () => {
    expect(resolveAddressInput('what is example.com')).toMatchObject({
      kind: 'search',
    });
  });

  it('rejects every other scheme', () => {
    for (const input of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'chrome://settings',
      'about:blank',
      'about:srcdoc',
      'ftp://example.com',
      'mailto:a@b.c',
    ]) {
      expect(resolveAddressInput(input)).toMatchObject({ kind: 'rejected' });
    }
  });

  it('rejects empty input', () => {
    expect(resolveAddressInput('')).toMatchObject({ kind: 'rejected' });
    expect(resolveAddressInput('   ')).toMatchObject({ kind: 'rejected' });
  });
});

describe('linkTargetFor', () => {
  const local = 'http://localhost:3000/';
  const remote = 'https://example.com/';

  it('opens a web link in Consola when the person chose Consola, local or not', () => {
    expect(linkTargetFor(local, 'consola', {})).toBe('consola');
    expect(linkTargetFor(remote, 'consola', {})).toBe('consola');
    expect(linkTargetFor(remote, 'consola', { button: 0 })).toBe('consola');
  });

  it('opens every link in the default browser when the person chose it', () => {
    expect(linkTargetFor(local, 'system', {})).toBe('system');
    expect(linkTargetFor(remote, 'system', { button: 0 })).toBe('system');
  });

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const)(
    'sends a link to the default browser while %s is held, whatever the choice',
    (held) => {
      expect(linkTargetFor(local, 'consola', { [held]: true })).toBe('system');
      expect(linkTargetFor(remote, 'consola', { [held]: true, button: 0 })).toBe('system');
      expect(linkTargetFor(remote, 'system', { [held]: true })).toBe('system');
    },
  );

  it('sends a middle-clicked link to the default browser', () => {
    expect(linkTargetFor(local, 'consola', { button: 1 })).toBe('system');
    expect(linkTargetFor(remote, 'consola', { button: 1 })).toBe('system');
  });

  it('never sends a link that is not a web page into a page', () => {
    expect(linkTargetFor('file:///etc/passwd', 'consola', {})).toBe('system');
    expect(linkTargetFor('mailto:someone@example.com', 'consola', {})).toBe('system');
    expect(linkTargetFor('not a url', 'consola', {})).toBe('system');
  });
});
