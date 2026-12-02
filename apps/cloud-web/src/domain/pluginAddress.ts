import { fixedPieces, placeholderSlots, withDefaults } from './placeholders';

/*
 * A plugin's MCP server address with parts left to fill in (`https://${TENANT}.tracker.example/mcp`),
 * and an address a person filled in from it (CON-268). The plugin decides where its server is; the
 * person fills in only what it leaves, and each part takes only what its place in the address
 * allows, so a value can never move the address to another host. An address that no longer has the
 * plugin's fixed pieces is the person's own, which they may connect as any other.
 *
 * Nothing here builds a regular expression from a plugin's text: the fixed pieces are found by a
 * scan, left to right, and the address and its parts are capped.
 */

/** How many parts an address may leave to fill in, and how long it may be. */
export const ADDRESS_SLOTS_MAX = 8;
export const ADDRESS_CHARS_MAX = 2048;

/** What a part left to fill in may hold, by where it stands. */
export type SlotKind =
  /** The address's start: `https://` and a host name, with a port if any. */
  | 'origin'
  /** The whole host: a host name. */
  | 'host'
  /** Part of the host, or its port: one label of letters, digits and hyphens. */
  | 'label'
  /** Anything after the host: no `/`, `\`, `..`, `?`, `#`, `%` or space. */
  | 'segment';

export type AddressSlot = { name: string; kind: SlotKind };

/** A plugin's address, read: the fixed pieces between its parts, and each part. */
export type AddressTemplate = {
  /** Always one more than `slots`: what comes before each part, then what follows the last. */
  pieces: string[];
  slots: AddressSlot[];
};

/**
 * A plugin's address read as a template, a part with a default filled in with it first; null for
 * one too long, with too many parts, or with two parts side by side, which no scan could tell apart.
 */
export function addressTemplateOf(url: string): AddressTemplate | null {
  const written = withDefaults(url);
  if (written.length > ADDRESS_CHARS_MAX) return null;
  const names = placeholderSlots(written);
  if (names.length > ADDRESS_SLOTS_MAX) return null;
  const pieces = fixedPieces(written);
  if (pieces.slice(1, -1).some((piece) => piece === '')) return null;
  const kinds = kindsOf(pieces);
  return { pieces, slots: names.map((name, at) => ({ name, kind: kinds[at] ?? 'segment' })) };
}

/** Where each part stands: walks the fixed pieces through the scheme, the host and the rest. */
function kindsOf(pieces: readonly string[]): SlotKind[] {
  const kinds: SlotKind[] = [];
  let place: 'scheme' | 'host' | 'rest' = 'scheme';
  // Whether the host has nothing in it yet, so a part here would begin it.
  let hostEmpty = true;
  for (let at = 0; at < pieces.length - 1; at++) {
    const piece = pieces[at] ?? '';
    for (let index = 0; index < piece.length; index++) {
      if (place === 'scheme') {
        if (piece.startsWith('://', index)) {
          place = 'host';
          hostEmpty = true;
          index += 2;
        }
      } else if (place === 'host') {
        if ('/?#'.includes(piece.charAt(index))) place = 'rest';
        else hostEmpty = false;
      }
    }
    const next = pieces[at + 1] ?? '';
    const last = at === pieces.length - 2;
    let kind: SlotKind = 'segment';
    if (place === 'scheme') {
      // A part that begins the address is where it goes; a part inside a scheme takes nothing.
      if (at === 0 && piece === '') {
        kind = 'origin';
        place = 'host';
        hostEmpty = false;
      }
    } else if (place === 'host') {
      const endsHost = next === '' ? last : '/?#:'.includes(next.charAt(0));
      kind = hostEmpty && endsHost ? 'host' : 'label';
      hostEmpty = false;
    }
    kinds.push(kind);
  }
  return kinds;
}

/** Letters A to Z in their small case, nothing else changed, so every index stays where it is. */
function asciiLower(text: string): string {
  let lower = '';
  for (const character of text) {
    const code = character.charCodeAt(0);
    lower += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
  }
  return lower;
}

/**
 * The values an address gives a template's parts, found by a scan left to right (each fixed piece
 * the first time it follows the last, the final one at the very end, case aside), or null when its
 * fixed pieces are not all there.
 */
export function valuesIn(template: AddressTemplate, address: string): string[] | null {
  const { pieces } = template;
  const text = asciiLower(address);
  const [first = '', ...rest] = pieces.map(asciiLower);
  if (!text.startsWith(first)) return null;
  if (rest.length === 0) return text === first ? [] : null;
  const values: string[] = [];
  let at = first.length;
  for (const [index, piece] of rest.entries()) {
    if (index === rest.length - 1) {
      const end = text.length - piece.length;
      if (end < at || !text.endsWith(piece)) return null;
      values.push(address.slice(at, end));
    } else {
      const found = text.indexOf(piece, at);
      if (found === -1) return null;
      values.push(address.slice(at, found));
      at = found + piece.length;
    }
  }
  return values;
}

const LABEL = /^[A-Za-z0-9-]{1,63}$/;

function isHostName(value: string): boolean {
  return value.length <= 253 && value.split('.').every((label) => LABEL.test(label));
}

/** Whether a value may stand in a part of a kind. */
export function fitsSlot(kind: SlotKind, value: string): boolean {
  switch (kind) {
    case 'label':
      return LABEL.test(value);
    case 'host':
      return isHostName(value);
    case 'origin': {
      if (!asciiLower(value).startsWith('https://')) return false;
      const [host = '', port, ...more] = value.slice('https://'.length).split(':');
      return (
        more.length === 0 && isHostName(host) && (port === undefined || /^\d{1,5}$/.test(port))
      );
    }
    case 'segment':
      return (
        value !== '' &&
        value !== '.' &&
        !value.includes('..') &&
        !/[/\\?#%\s\p{Cc}\p{Cf}]/u.test(value)
      );
  }
}

/** Whether an address is a template's, filled in by its rules, or the person's own, or neither. */
export type AddressFit =
  /** The plugin's address, each part filled in as its place allows. */
  | { kind: 'plugin' }
  /** Not the plugin's: its fixed pieces are not all there. The person's own. */
  | { kind: 'own' }
  /** The plugin's, with a part that holds what its place does not allow. */
  | { kind: 'refused'; slot: AddressSlot }
  /** The plugin's, with one part filled in two ways. */
  | { kind: 'differs'; name: string }
  /** The plugin's pieces, which the address, as a browser reads it, puts somewhere else. */
  | { kind: 'elsewhere' };

export function addressFit(template: AddressTemplate, address: string): AddressFit {
  if (address.length > ADDRESS_CHARS_MAX) return { kind: 'own' };
  const values = valuesIn(template, address);
  if (values === null) return { kind: 'own' };
  const given = new Map<string, string>();
  for (const [index, slot] of template.slots.entries()) {
    const value = values[index] ?? '';
    if (!fitsSlot(slot.kind, value)) return { kind: 'refused', slot };
    const before = given.get(slot.name);
    if (before !== undefined && before !== value) return { kind: 'differs', name: slot.name };
    given.set(slot.name, value);
  }
  return readsAsWritten(address) ? { kind: 'plugin' } : { kind: 'elsewhere' };
}

/**
 * Whether a browser reads an address's scheme and host as they are written: what is between `://`
 * and the first `/`, `?` or `#`, its port aside. An address no browser reads is left to the form's
 * own check of it.
 */
function readsAsWritten(address: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return true;
  }
  const split = address.indexOf('://');
  if (split === -1) return false;
  const scheme = asciiLower(address.slice(0, split));
  const after = address.slice(split + 3);
  let hostEnd = 0;
  while (hostEnd < after.length && !'/?#'.includes(after.charAt(hostEnd))) hostEnd++;
  const authority = after.slice(0, hostEnd);
  const host = asciiLower(authority.replace(/:\d*$/, ''));
  return parsed.protocol === `${scheme}:` && parsed.hostname === host;
}

/** Whether every part a template leaves sits after its host, so its host is the plugin's own. */
export function hostIsFixed(template: AddressTemplate): boolean {
  return template.slots.every((slot) => slot.kind === 'segment');
}
