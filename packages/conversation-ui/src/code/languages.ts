/**
 * The languages code is coloured in, and the names people and agents write for each: a fence's
 * language (`ts`), a command's (`shellscript`, as `commandHighlightLanguage` answers) and a file's
 * extension. A name with no grammar here is drawn as plain text, as any unknown one is.
 *
 * Only the names are here, so a view can ask before anything is loaded: the grammars are
 * `grammars.ts`'s, each in a chunk of its own. One that drags in many others (C++, PHP, Ruby,
 * GraphQL, Vue) is left out.
 */

/** Each language by its grammar's name, with the other names and the file extensions it goes by. */
const NAMES = {
  c: ['h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'objc', 'm'],
  csharp: ['c#', 'cs'],
  css: ['pcss', 'postcss'],
  dart: [],
  diff: ['patch', 'udiff'],
  docker: ['dockerfile', 'containerfile'],
  go: ['golang'],
  hcl: ['tf', 'terraform', 'tfvars'],
  html: ['htm', 'xhtml', 'svg', 'vue', 'svelte'],
  ini: [
    'conf',
    'cfg',
    'properties',
    'editorconfig',
    'gitconfig',
    'gitignore',
    'npmrc',
    'dotenv',
    'env',
  ],
  java: [],
  javascript: ['js', 'mjs', 'cjs', 'node'],
  json: ['webmanifest', 'map', 'ipynb'],
  jsonc: ['json5', 'jsonl', 'ndjson'],
  kotlin: ['kt', 'kts'],
  lua: [],
  make: ['makefile', 'mk', 'gnumakefile'],
  markdown: ['md', 'mdx', 'mdc'],
  powershell: ['ps1', 'psm1', 'ps', 'pwsh'],
  proto: ['protobuf'],
  python: ['py', 'pyi', 'python3', 'py3'],
  rust: ['rs'],
  scss: ['sass', 'less'],
  shellscript: ['bash', 'sh', 'shell', 'zsh', 'fish', 'ksh', 'bashrc', 'zshrc'],
  shellsession: ['console', 'shell-session', 'sh-session', 'terminal'],
  sql: ['mysql', 'postgres', 'postgresql', 'psql', 'sqlite', 'plsql'],
  swift: [],
  toml: ['lock'],
  tsx: ['jsx'],
  typescript: ['ts', 'mts', 'cts'],
  xml: ['plist', 'xsd', 'xsl', 'csproj'],
  yaml: ['yml'],
} as const;

/** A language with a grammar, by its grammar's name. */
export type CodeLanguage = keyof typeof NAMES;

const LANGUAGE_OF = new Map<string, CodeLanguage>(
  (Object.entries(NAMES) as Array<[CodeLanguage, readonly string[]]>).flatMap(
    ([language, names]) => [
      [language, language] as const,
      ...names.map((name) => [name, language] as const),
    ],
  ),
);

/** Every language with a grammar. */
export const CODE_LANGUAGES: readonly CodeLanguage[] = Object.keys(NAMES) as CodeLanguage[];

/** The language a fence or a caller names, or null when its code is drawn as plain text. */
export function codeLanguage(name: string | null | undefined): CodeLanguage | null {
  if (name === null || name === undefined) return null;
  return LANGUAGE_OF.get(name.trim().toLowerCase()) ?? null;
}

/** The language a file's name says it holds, or null when its text is drawn as plain. */
export function languageOfPath(path: string): CodeLanguage | null {
  const name = path.split(/[\\/]/u).at(-1)?.toLowerCase() ?? '';
  const extension = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  const whole = LANGUAGE_OF.get(name.replace(/^\./u, ''));
  if (extension === '') return whole ?? null;
  return LANGUAGE_OF.get(extension) ?? whole ?? null;
}
