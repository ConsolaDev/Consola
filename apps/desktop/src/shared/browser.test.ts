import { describe, expect, it } from 'vitest';
import {
  agentBrowserAccessFor,
  BROWSER_SEARCH_ENGINES,
  BROWSER_SEARCH_URL_TEMPLATES,
  browserPartitionFor,
  fillSearchUrlTemplate,
  isAllowedPageUrl,
  isBrowserSearchEngine,
  isValidSearchUrlTemplate,
  isLoopbackHost,
  linkTargetFor,
  resolveAddressInput,
  searchUrlTemplateFor,
} from './browser';
import type { BrowserSearchEngine } from './browser';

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
  /** With the default engine, DuckDuckGo. */
  const resolve = (input: string) =>
    resolveAddressInput(input, BROWSER_SEARCH_URL_TEMPLATES.duckduckgo);

  it('opens localhost over http, as typed', () => {
    expect(resolve('localhost:3000')).toEqual({
      kind: 'url',
      url: 'http://localhost:3000/',
    });
  });

  it('defaults a dotted host to https', () => {
    expect(resolve('example.com')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
  });

  it('opens an IP with a port and path over http', () => {
    expect(resolve('127.0.0.1:8080/x')).toEqual({
      kind: 'url',
      url: 'http://127.0.0.1:8080/x',
    });
  });

  it('opens a bracketed IPv6 loopback with a port', () => {
    expect(resolve('[::1]:5173')).toEqual({
      kind: 'url',
      url: 'http://[::1]:5173/',
    });
  });

  it('opens a non-loopback host:port over https', () => {
    expect(resolve('myhost:8443')).toEqual({
      kind: 'url',
      url: 'https://myhost:8443/',
    });
  });

  it('keeps an explicit scheme, whatever its case', () => {
    expect(resolve('HTTPS://Example.com')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
    expect(resolve('http://example.com/a?b=1')).toEqual({
      kind: 'url',
      url: 'http://example.com/a?b=1',
    });
  });

  it('trims the input', () => {
    expect(resolve('  example.com  ')).toEqual({
      kind: 'url',
      url: 'https://example.com/',
    });
  });

  it('searches DuckDuckGo for words with a space', () => {
    expect(resolve('foo bar')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=foo%20bar',
    });
  });

  it('searches for a single word with no dot and no colon', () => {
    expect(resolve('foo')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=foo',
    });
  });

  it('searches for text that merely contains an address', () => {
    expect(resolve('what is example.com')).toMatchObject({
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
      expect(resolve(input)).toMatchObject({ kind: 'rejected' });
    }
  });

  it('rejects empty input', () => {
    expect(resolve('')).toMatchObject({ kind: 'rejected' });
    expect(resolve('   ')).toMatchObject({ kind: 'rejected' });
  });
});

describe('search engines', () => {
  it("knows t3code's engines, DuckDuckGo first", () => {
    expect(BROWSER_SEARCH_ENGINES).toEqual([
      'duckduckgo',
      'google',
      'bing',
      'brave',
      'kagi',
      'ecosia',
      'custom',
    ]);
    expect(isBrowserSearchEngine('kagi')).toBe(true);
    expect(isBrowserSearchEngine('yahoo')).toBe(false);
    expect(isBrowserSearchEngine(undefined)).toBe(false);
  });

  it.each([
    ['duckduckgo', 'https://duckduckgo.com/?q=vite%20config'],
    ['google', 'https://www.google.com/search?q=vite%20config'],
    ['bing', 'https://www.bing.com/search?q=vite%20config'],
    ['brave', 'https://search.brave.com/search?q=vite%20config'],
    ['kagi', 'https://kagi.com/search?q=vite%20config'],
    ['ecosia', 'https://www.ecosia.org/search?q=vite%20config'],
  ] as const)('searches %s with its own URL', (engine, url) => {
    const template = searchUrlTemplateFor({
      browserSearchEngine: engine,
      browserCustomSearchUrl: 'https://search.sprocket.test/?q=%s',
    });
    expect(fillSearchUrlTemplate(template, 'vite config')).toBe(url);
    expect(resolveAddressInput('vite config', template)).toEqual({ kind: 'search', url });
  });

  it('puts the encoded terms in every %s', () => {
    expect(fillSearchUrlTemplate('https://search.sprocket.test/?q=%s&again=%s', 'a&b c')).toBe(
      'https://search.sprocket.test/?q=a%26b%20c&again=a%26b%20c',
    );
  });

  it('searches with a valid custom URL, trimmed', () => {
    const template = searchUrlTemplateFor({
      browserSearchEngine: 'custom',
      browserCustomSearchUrl: '  https://search.sprocket.test/find?terms=%s  ',
    });
    expect(template).toBe('https://search.sprocket.test/find?terms=%s');
    expect(resolveAddressInput('catalog portal', template)).toEqual({
      kind: 'search',
      url: 'https://search.sprocket.test/find?terms=catalog%20portal',
    });
    // An address is still an address.
    expect(resolveAddressInput('localhost:3000', template)).toEqual({
      kind: 'url',
      url: 'http://localhost:3000/',
    });
  });

  it.each([
    ['', 'empty'],
    ['https://search.sprocket.test/?q=', 'no %s'],
    ['ftp://search.sprocket.test/?q=%s', 'not http or https'],
    ['javascript:alert("%s")', 'a script'],
    ['search.sprocket.test/?q=%s', 'no scheme'],
    ['https://%s.sprocket.test/', '%s in the host'],
    ['https://search.sprocket.test:%s/', '%s in the port'],
    ['https://%s@search.sprocket.test/', '%s in the user'],
    ['https://ada:%s@search.sprocket.test/', '%s in the password'],
  ])('falls back to DuckDuckGo for %j (%s)', (custom) => {
    expect(isValidSearchUrlTemplate(custom)).toBe(false);
    const template = searchUrlTemplateFor({
      browserSearchEngine: 'custom',
      browserCustomSearchUrl: custom,
    });
    expect(template).toBe(BROWSER_SEARCH_URL_TEMPLATES.duckduckgo);
    expect(resolveAddressInput('foo bar', template)).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=foo%20bar',
    });
  });

  it.each([
    'https://search.sprocket.test/?q=%s',
    'http://localhost:8080/search/%s',
    'https://search.sprocket.test/#q=%s',
    'https://ada@search.sprocket.test/?q=%s',
  ])('takes %j as a custom URL', (custom) => {
    expect(isValidSearchUrlTemplate(custom)).toBe(true);
  });

  it('keeps every engine but Custom away from the custom URL', () => {
    const engines: BrowserSearchEngine[] = BROWSER_SEARCH_ENGINES.filter(
      (engine) => engine !== 'custom',
    );
    for (const engine of engines) {
      expect(
        searchUrlTemplateFor({
          browserSearchEngine: engine,
          browserCustomSearchUrl: 'https://search.sprocket.test/?q=%s',
        }),
      ).not.toContain('sprocket');
    }
  });
});

describe('agentBrowserAccessFor', () => {
  it.each([
    [true, undefined, true],
    [false, undefined, false],
    [true, 'on', true],
    [false, 'on', true],
    [true, 'off', false],
    [false, 'off', false],
  ] as const)('with the app %s and the workspace %s, allows: %s', (app, workspace, allowed) => {
    expect(agentBrowserAccessFor(app, workspace)).toBe(allowed);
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
