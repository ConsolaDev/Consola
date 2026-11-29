/**
 * What kind of preview a file is: t3's `filePreviewKind`, from `shared`'s `filePreview.ts`, with
 * the office and binary kinds it reads first. The rest of that file (the EPUB viewer's address,
 * the text decoder and the workspace browser's preview paths) serves t3's file viewers, which a
 * conversation does not open.
 */
import {
  audioMimeTypeFromExtension,
  mediaMimeTypeFromExtension,
} from '@consola/harness-core/shared/mediaPreview';
import { GENERIC_MIME_TYPES } from '@consola/harness-core/shared/image';

export type FilePreviewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'html'
  | 'markdown'
  | 'mermaid'
  | 'font'
  | 'archive'
  | 'sqlite'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'odt'
  | 'ods'
  | 'odp'
  | 'rtf'
  | 'epub'
  | 'ipynb'
  | 'text'
  | 'unsupported';

export function filePreviewKind(
  file: { readonly name: string; readonly mimeType?: string },
  options?: { readonly richDocuments?: boolean },
): FilePreviewKind {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const name = file.name.toLowerCase();
  const extension = name.slice(name.lastIndexOf('.'));
  const generic = !mime || GENERIC_MIME_TYPES.has(mime) || mime === 'text/plain';
  const richDocuments = options?.richDocuments !== false;
  const office = richDocuments ? officePreviewKind(file) : null;
  if (office) return office;
  const binary = binaryPreviewKind(file);
  if (binary) return binary;
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/html') return 'html';
  if (mime === 'text/markdown' || mime === 'text/x-markdown') return 'markdown';
  if (richDocuments && mime === 'text/vnd.mermaid') return 'mermaid';
  if (richDocuments && mime.startsWith('font/')) return 'font';
  // Linux's MIME database also assigns .otf to OpenDocument formula templates.
  // FontFace validates the actual bytes before a specimen is shown.
  if (
    richDocuments &&
    extension === '.otf' &&
    mime === 'application/vnd.oasis.opendocument.formula-template'
  ) {
    return 'font';
  }
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/') && !generic) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (generic) {
    if (extension === '.pdf') return 'pdf';
    if (/^\.html?$/.test(extension)) return 'html';
    if (/^\.(md|markdown|mdown|mkd|mdx)$/.test(extension)) return 'markdown';
    if (richDocuments && /^\.(mmd|mermaid)$/.test(extension)) return 'mermaid';
    if (richDocuments && isWorkspaceFontPreviewPath(name)) return 'font';
    if (richDocuments && extension === '.rtf') return 'text';
    const media = mediaMimeTypeFromExtension(extension);
    if (media?.startsWith('image/')) return 'image';
    if (media?.startsWith('video/')) return 'video';
    if (audioMimeTypeFromExtension(extension) !== null) return 'audio';
    if (
      /^\.(txt|log|json|jsonc|jsonl|ndjson|yaml|yml|toml|ini|conf|config|env|csv|tsv|xml|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|mts|cts|py|pyi|rb|go|rs|swift|kt|kts|java|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|sql|graphql|gql|vue|svelte|r|lua|ex|exs|erl|hs|clj|dart|diff|patch|lock|properties|gradle)$/.test(
        extension,
      ) ||
      /^(dockerfile|makefile|gemfile|rakefile|license|readme|\.gitignore|\.gitattributes|\.editorconfig|\.env)(\.|$)/i.test(
        name.split(/[\\/]/).at(-1) ?? '',
      )
    ) {
      return 'text';
    }
  }
  if (
    mime.startsWith('text/') ||
    /^(application\/(json|.*\+json|xml|.*\+xml|javascript|x-javascript|yaml|x-yaml|toml|sql))$/.test(
      mime,
    )
  ) {
    return 'text';
  }
  return 'unsupported';
}

const BINARY_MIME_TYPES = new Map([
  ['.zip', 'application/zip'],
  ['.jar', 'application/java-archive'],
  ['.tar', 'application/x-tar'],
  ['.gz', 'application/gzip'],
  ['.tgz', 'application/gzip'],
  ['.sqlite', 'application/vnd.sqlite3'],
  ['.sqlite3', 'application/vnd.sqlite3'],
  ['.db', 'application/vnd.sqlite3'],
]);

export function binaryPreviewKind(file: {
  readonly name: string;
  readonly mimeType?: string;
}): 'archive' | 'sqlite' | null {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (['application/vnd.sqlite3', 'application/x-sqlite3', 'application/x-sqlite'].includes(mime)) {
    return 'sqlite';
  }
  if (
    [
      'application/zip',
      'application/x-zip-compressed',
      'application/java-archive',
      'application/x-java-archive',
      'application/x-tar',
      'application/gzip',
      'application/x-gzip',
      'application/x-compressed-tar',
    ].includes(mime)
  ) {
    return 'archive';
  }
  if (mime && !GENERIC_MIME_TYPES.has(mime) && mime !== 'text/plain') return null;
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  const inferred = BINARY_MIME_TYPES.get(extension);
  return inferred === 'application/vnd.sqlite3' ? 'sqlite' : inferred ? 'archive' : null;
}

const OFFICE_MIME_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  rtf: 'application/rtf',
  epub: 'application/epub+zip',
  ipynb: 'application/x-ipynb+json',
} as const;

export type OfficePreviewKind = keyof typeof OFFICE_MIME_TYPES;

export function officePreviewKind(file: {
  readonly name: string;
  readonly mimeType?: string;
}): OfficePreviewKind | null {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mime === 'text/rtf') return 'rtf';
  for (const kind of Object.keys(OFFICE_MIME_TYPES) as OfficePreviewKind[]) {
    if (mime === OFFICE_MIME_TYPES[kind]) return kind;
    if (
      (!mime ||
        GENERIC_MIME_TYPES.has(mime) ||
        mime === 'text/plain' ||
        ((kind === 'docx' || kind === 'xlsx' || kind === 'pptx') &&
          (mime === 'application/x-ole-storage' || mime === 'application/cdfv2')) ||
        (kind === 'ipynb' && mime === 'application/json')) &&
      file.name.toLowerCase().endsWith(`.${kind}`)
    ) {
      return kind;
    }
  }
  return null;
}

export function isWorkspaceFontPreviewPath(path: string): boolean {
  return /\.(ttf|otf|woff2?)$/i.test(path);
}
