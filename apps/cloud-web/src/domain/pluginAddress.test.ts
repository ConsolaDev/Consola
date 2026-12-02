import { describe, expect, it } from 'vitest';
import {
  ADDRESS_CHARS_MAX,
  ADDRESS_SLOTS_MAX,
  addressFit,
  addressTemplateOf,
  fitsSlot,
  hostIsFixed,
  valuesIn,
} from './pluginAddress';
import type { AddressTemplate } from './pluginAddress';

function template(url: string): AddressTemplate {
  const read = addressTemplateOf(url);
  if (read === null) throw new Error(`no template: ${url}`);
  return read;
}

const kinds = (url: string) => template(url).slots.map((slot) => [slot.name, slot.kind]);

describe('a plugin’s address with parts to fill in', () => {
  it('knows what each part may hold by where it stands', () => {
    expect(kinds('https://${TENANT}.tracker.example/mcp')).toEqual([['TENANT', 'label']]);
    expect(kinds('https://api.${REGION}.tracker.example/mcp')).toEqual([['REGION', 'label']]);
    expect(kinds('https://${HOST}/mcp')).toEqual([['HOST', 'host']]);
    expect(kinds('https://${HOST}')).toEqual([['HOST', 'host']]);
    expect(kinds('https://${HOST}:8443/mcp')).toEqual([['HOST', 'host']]);
    expect(kinds('https://mcp.tracker.example:${PORT}/mcp')).toEqual([['PORT', 'label']]);
    expect(kinds('${SERVER_URL}/mcp')).toEqual([['SERVER_URL', 'origin']]);
    expect(kinds('https://mcp.tracker.example/${TEAM}/mcp?board=${BOARD}')).toEqual([
      ['TEAM', 'segment'],
      ['BOARD', 'segment'],
    ]);
    // A part inside the scheme takes nothing an address could use.
    expect(kinds('http${S}://mcp.tracker.example')).toEqual([['S', 'segment']]);
  });

  it('fills a part that has a default with it first', () => {
    expect(template('https://api.${REGION:-eu}.tracker.example/${TEAM}').pieces).toEqual([
      'https://api.eu.tracker.example/',
      '',
    ]);
  });

  it('is not read when it is too long, has too many parts, or two side by side', () => {
    expect(addressTemplateOf(`https://x.example/${'a'.repeat(ADDRESS_CHARS_MAX)}`)).toBeNull();
    const many = Array.from({ length: ADDRESS_SLOTS_MAX + 1 }, (_, at) => `\${P${at}}`).join('/');
    expect(addressTemplateOf(`https://x.example/${many}`)).toBeNull();
    expect(addressTemplateOf('https://${A}${B}.example')).toBeNull();
  });

  it('says whether its host is the plugin’s own', () => {
    expect(hostIsFixed(template('https://mcp.tracker.example/${TEAM}'))).toBe(true);
    expect(hostIsFixed(template('https://mcp.tracker.example/mcp'))).toBe(true);
    expect(hostIsFixed(template('https://${T}.tracker.example/mcp'))).toBe(false);
    expect(hostIsFixed(template('${URL}/mcp'))).toBe(false);
  });
});

describe('the values an address gives its parts', () => {
  it('are found by a scan of the fixed pieces, case aside, the last at the very end', () => {
    const regional = template('https://api.${REGION}.tracker.example/mcp');
    expect(valuesIn(regional, 'https://api.eu2.tracker.example/mcp')).toEqual(['eu2']);
    expect(valuesIn(regional, 'HTTPS://API.EU2.Tracker.Example/mcp')).toEqual(['EU2']);
    expect(valuesIn(regional, 'https://api.eu2.tracker.example/mcp/more')).toBeNull();
    expect(valuesIn(regional, 'https://evil.example/?api.x.tracker.example/mcp')).toBeNull();
    const two = template('https://${T}.tracker.example/${TEAM}/mcp');
    expect(valuesIn(two, 'https://acme.tracker.example/core/mcp')).toEqual(['acme', 'core']);
    expect(
      valuesIn(template('https://mcp.tracker.example/mcp'), 'https://mcp.tracker.example/mcp'),
    ).toEqual([]);
  });

  it('scan in a time that grows with the address, whatever the plugin wrote', () => {
    // A template written to make a backtracking expression take forever finds its answer at once.
    const hostile = template(`https://x.example/${'a'.repeat(30)}\${P}${'a'.repeat(30)}!`);
    const started = performance.now();
    expect(valuesIn(hostile, `https://x.example/${'a'.repeat(1900)}`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('what a part may hold', () => {
  it('in a host: one label, or a host name; at the start, an https address’s start', () => {
    expect(fitsSlot('label', 'eu-2')).toBe(true);
    for (const value of ['', 'eu.2', 'eu/2', 'eu 2', 'evil.example#', 'é']) {
      expect(fitsSlot('label', value)).toBe(false);
    }
    expect(fitsSlot('host', 'mcp.sprocket.example')).toBe(true);
    for (const value of ['mcp..example', 'mcp.example/x', 'user@mcp.example', 'mcp.example:1']) {
      expect(fitsSlot('host', value)).toBe(false);
    }
    expect(fitsSlot('origin', 'https://mcp.sprocket.example')).toBe(true);
    expect(fitsSlot('origin', 'https://mcp.sprocket.example:8443')).toBe(true);
    for (const value of ['http://mcp.example', 'https://mcp.example/x', 'https://a@b.example']) {
      expect(fitsSlot('origin', value)).toBe(false);
    }
  });

  it('after the host: one part of a path, with no way out of it', () => {
    expect(fitsSlot('segment', 'core-team_1')).toBe(true);
    for (const value of [
      '',
      '.',
      '..',
      'a/b',
      String.raw`a\b`,
      'a?b',
      'a#b',
      '%2e%2e',
      'a b',
      'a\u{200B}b',
    ]) {
      expect(fitsSlot('segment', value)).toBe(false);
    }
  });
});

describe('an address filled in from a plugin’s', () => {
  const regional = template('https://api.${REGION}.tracker.example/mcp');

  it('is the plugin’s when each part holds what its place allows', () => {
    expect(addressFit(regional, 'https://api.eu2.tracker.example/mcp')).toEqual({ kind: 'plugin' });
    expect(addressFit(template('${URL}/mcp'), 'https://mcp.sprocket.example/mcp')).toEqual({
      kind: 'plugin',
    });
  });

  it('is refused, naming the part, when a value would move it elsewhere', () => {
    expect(addressFit(regional, 'https://api.evil.example/x.tracker.example/mcp')).toEqual({
      kind: 'refused',
      slot: { name: 'REGION', kind: 'label' },
    });
    const team = template('https://mcp.tracker.example/${TEAM}/mcp');
    expect(addressFit(team, 'https://mcp.tracker.example/../mcp')).toMatchObject({
      kind: 'refused',
    });
  });

  it('is refused when one part is filled in two ways', () => {
    const twice = template('https://${R}.tracker.example/${R}/mcp');
    expect(addressFit(twice, 'https://eu.tracker.example/eu/mcp')).toEqual({ kind: 'plugin' });
    expect(addressFit(twice, 'https://eu.tracker.example/us/mcp')).toEqual({
      kind: 'differs',
      name: 'R',
    });
  });

  it('is the person’s own once its fixed pieces are not all there', () => {
    expect(addressFit(regional, 'https://mcp.other.example/mcp')).toEqual({ kind: 'own' });
    expect(addressFit(regional, 'https://api.eu.tracker.example/mcp2')).toEqual({ kind: 'own' });
    const fixed = template('https://mcp.tracker.example/mcp');
    expect(addressFit(fixed, 'https://mcp.tracker.example/mcp')).toEqual({ kind: 'plugin' });
    expect(addressFit(fixed, 'https://mcp.tracker.example/v2')).toEqual({ kind: 'own' });
  });

  it('is held to where a browser reads its host, not to how it is written', () => {
    // The fixed pieces are all there, but the browser reads the host before the `@`.
    const after = template('https://${USER}@mcp.tracker.example/mcp');
    expect(addressFit(after, 'https://evil@mcp.tracker.example/mcp')).toEqual({
      kind: 'elsewhere',
    });
  });
});
