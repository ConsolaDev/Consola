// Checks that an outside contributor's pull request description carries what
// a review needs (.github/pull_request_template.md): a Verification section,
// a screenshot or video when UI files changed (or the words "No visual
// change"), and the `Agent:` line.
//
// It checks presence, not quality. A maintainer still reads the description;
// this only saves a round trip for what is plainly missing. So each rule errs
// towards passing: a false failure on a good description costs more than a
// thin one getting through. pr-evidence.yml runs it on pull requests from
// people outside the repository.
//
// Locally: gh pr view <number> --json body,files | node .github/scripts/check-pr-evidence.mjs

import { readFileSync } from 'node:fs';

/** Where the code that draws a screen lives. A changed `.tsx` or `.css` file here is a UI change. */
export const UI_FOLDERS = [
  'apps/desktop/src/renderer/',
  'apps/cloud-web/src/',
  'packages/conversation-ui/src/',
  'apps/website/',
];

/**
 * Whether a changed file draws something on screen: a `.tsx` or `.css` file
 * under one of UI_FOLDERS that is not a test or a test helper.
 *
 * @param {string} path the file's path from the repository's root
 */
export function isUiFile(path) {
  if (!UI_FOLDERS.some((folder) => path.startsWith(folder))) return false;
  if (!/\.(?:tsx|css)$/.test(path)) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment === 'tests' || segment === 'testing')) return false;
  return !segments.at(-1).includes('.test.');
}

// A picture or a video: a Markdown image (inline or by reference), an HTML
// <img> or <video>, or the bare link GitHub inserts for a dragged-in video.
const MEDIA = [
  /!\[[^\]]*\]\s*[([]/,
  /<(?:img|video)\b/i,
  /https:\/\/github\.com\/user-attachments\/assets\//,
];

// "Tests pass", "All tests passed", "CI is green": a claim, not what was seen.
const ONLY_A_CLAIM =
  /^(?:all )?(?:the )?(?:tests?|ci|checks?) (?:all )?(?:pass|passes|passed|passing|are passing|is passing|green|is green|are green)$/;

const AGENT_EXAMPLE = '`Agent: Claude Opus 5.5 in Claude Code`';

/**
 * What a pull request's description lacks, as sentences its author can act
 * on. Empty when it has everything.
 *
 * @param {{ body: string | null | undefined, files: string[] }} pullRequest
 *   `body` the description as written, `files` the paths it changes
 * @returns {string[]}
 */
export function evidenceProblems({ body, files }) {
  const lines = visibleLines(body ?? '');
  const problems = [];

  // The template says Verification; a description written without it often
  // says Tests or Testing for the same thing.
  const verification = section(lines, /^(?:verification|tests?|testing)\b/);
  if (verification === null) {
    problems.push(
      'Add a `## Verification` section: what you ran or did to check the change, and what you saw.',
    );
  } else if (!hasWords(verification)) {
    problems.push(
      'The `## Verification` section is empty. Say what you ran or did to check the change, and what you saw.',
    );
  } else if (ONLY_A_CLAIM.test(words(verification))) {
    problems.push(
      'The `## Verification` section only says the tests pass, which is not evidence. Say what you ran or did to check the change, and what you saw.',
    );
  }

  // A UI file can change with nothing on screen changing (a renamed prop), so
  // the author can say so, in the template's fixed words.
  const uiFiles = files.filter(isUiFile);
  const text = lines.map((line) => line.text).join('\n');
  const noVisualChange = ` ${words(text)} `.includes(' no visual change');
  if (uiFiles.length > 0 && !noVisualChange && !MEDIA.some((pattern) => pattern.test(text))) {
    const more = uiFiles.length > 1 ? ` and ${uiFiles.length - 1} more` : '';
    problems.push(
      `This pull request changes UI files (\`${uiFiles[0]}\`${more}) but its description has no screenshot or video. Drag before and after screenshots into the description, in the light and dark themes, and a short video when something moves. If nothing on screen changed, write "No visual change" under \`## Screenshots\`.`,
    );
  }

  // A `<placeholder>` left in the line is no value: only the words outside one count.
  const agents = lines
    .map(agentValue)
    .filter((value) => value !== null)
    .map((value) => value.split(/<[^>]*>/).join(' '));
  if (agents.length === 0) {
    problems.push(
      `End the description with an \`Agent:\` line naming the model and harness that wrote the code, like ${AGENT_EXAMPLE}, or \`Agent: none\`.`,
    );
  } else if (!agents.some((value) => hasWords(value))) {
    problems.push(
      `The \`Agent:\` line is empty. Name the model and harness that wrote the code, like ${AGENT_EXAMPLE}, or write \`Agent: none\`.`,
    );
  }

  return problems;
}

/**
 * The description's lines as GitHub shows them: HTML comments removed (an
 * unclosed one hides the rest), each marked when it sits in a fenced code
 * block, where a `#` is no heading.
 *
 * @param {string} body
 * @returns {Array<{ text: string, fenced: boolean }>}
 */
function visibleLines(body) {
  const visible = body.replaceAll(/\r\n?/g, '\n').replaceAll(/<!--[\s\S]*?(?:-->|$)/g, '');
  let fence = null;
  return visible.split('\n').map((text) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1][0] ?? null;
    if (fence === null && marker !== null) {
      fence = marker;
      return { text, fenced: true };
    }
    if (fence !== null) {
      if (marker === fence) fence = null;
      return { text, fenced: true };
    }
    return { text, fenced: false };
  });
}

/**
 * The text under the first heading whose words (see `words`) match `name`, at
 * any level, up to the next heading of the same level or higher. Null when
 * there is no such heading.
 *
 * @param {Array<{ text: string, fenced: boolean }>} lines
 * @param {RegExp} name
 */
function section(lines, name) {
  const heading = (line) => (line.fenced ? null : /^(#{1,6})[ \t]+(.*)$/.exec(line.text));
  const start = lines.findIndex((line) => {
    const match = heading(line);
    return match !== null && name.test(words(match[2]));
  });
  if (start === -1) return null;
  const level = heading(lines[start])[1].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => {
    const match = heading(line);
    return match !== null && match[1].length <= level;
  });
  // The Agent line closes the description, often straight after the last
  // section, but is none of its text.
  return (end === -1 ? rest : rest.slice(0, end))
    .filter((line) => agentValue(line) === null)
    .map((line) => line.text)
    .join('\n');
}

/**
 * The value of an `Agent:` line, or null when the line is not one. Bold or a
 * list marker around the label is fine.
 *
 * @param {{ text: string, fenced: boolean }} line
 */
function agentValue(line) {
  if (line.fenced) return null;
  const match = /^\s*(?:[-+]\s+)?agent\s*:(.*)$/i.exec(line.text.replaceAll(/[*_]/g, ''));
  return match === null ? null : match[1];
}

/** The text's letters and digits, lowercase, one space between runs. */
function words(text) {
  return text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function hasWords(text) {
  return words(text) !== '';
}

function main() {
  const { body, files } = JSON.parse(readFileSync(0, 'utf8'));
  const problems = evidenceProblems({
    body,
    files: files.map((file) => (typeof file === 'string' ? file : (file.path ?? file.filename))),
  });
  for (const problem of problems) console.log(`- ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log('The description has what a review needs.');
}

if (import.meta.main) main();
