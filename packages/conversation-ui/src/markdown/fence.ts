/**
 * What a fence's first line says (```` ```ts title="search.ts" ````): its language as written and
 * the file it names. Read from the message's own text, where the code block's place in the tree
 * says the fence is, so the allowlist lets nothing more through for it.
 */
import type { Element } from 'hast';

export interface Fence {
  /** The language as it was written, or null. */
  readonly language: string | null;
  /** The file the fence names, or null. */
  readonly title: string | null;
}

const NO_FENCE: Fence = { language: null, title: null };

const TITLE_ATTRIBUTE = /(?:^|\s)(?:title|file|filename)=(?:"([^"]+)"|'([^']+)'|(\S+))/iu;
const FILE_NAME = /^[\w@.][\w@./-]*\.[A-Za-z0-9]+$/u;
/** Characters that draw nothing or turn the text around them: no title holds one. */
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;
const MAX_TITLE_CHARS = 120;
const MAX_LANGUAGE_CHARS = 30;

const shown = (text: string, most: number): string | null => {
  const clean = text.replaceAll(UNSEEN, '').trim();
  if (clean === '') return null;
  return clean.length > most ? `${clean.slice(0, most)}…` : clean;
};

/** More of a first line than this is not read. */
const MAX_INFO_CHARS = 500;

/** What an info string (the fence's first line after its marks) says. */
export function readInfo(info: string): Fence {
  const trimmed = info.slice(0, MAX_INFO_CHARS).trim();
  if (trimmed === '') return NO_FENCE;
  const [first = '', ...others] = trimmed.split(/\s+/u);
  const meta = trimmed.slice(first.length);
  const attribute = TITLE_ATTRIBUTE.exec(meta);
  let title =
    attribute?.[1] ??
    attribute?.[2] ??
    attribute?.[3] ??
    others.find((each) => FILE_NAME.test(each));
  let language: string | null = first;
  // `ts:src/search.ts`, and a file's name in the language's place.
  const colon = first.indexOf(':');
  if (colon > 0) {
    const path = first.slice(colon + 1);
    language = first.slice(0, colon);
    title ??= FILE_NAME.test(path) ? path : undefined;
  } else if (title === undefined && FILE_NAME.test(first) && first.includes('/')) {
    title = first;
    language = first.slice(first.lastIndexOf('.') + 1);
  }
  return {
    language: shown(language, MAX_LANGUAGE_CHARS),
    title: title === undefined ? null : shown(title, MAX_TITLE_CHARS),
  };
}

/** Where a node stands in the text it was read from. */
export interface Placed {
  readonly position?:
    | {
        readonly start: { readonly offset?: number | undefined };
        readonly end: { readonly offset?: number | undefined };
      }
    | undefined;
}

/** A fence's first line after its marks, as it was written; null for a block that is no fence. */
export function infoOf(node: Placed | undefined, text: string): string | null {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  const firstLine = /^[^\r\n]*/u.exec(text.slice(start, end))?.[0] ?? '';
  return /^(?:`{3,}|~{3,})(.*)$/u.exec(firstLine.trimStart())?.[1] ?? null;
}

/** The fence a code block was written with, or nothing for one that was not a fence. */
export function fenceOf(node: Element | undefined, text: string): Fence {
  const info = infoOf(node, text);
  return info === null ? NO_FENCE : readInfo(info);
}
