import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { evidenceProblems, isUiFile } from './check-pr-evidence.mjs';

const UI = 'apps/desktop/src/renderer/components/InfoPanel/InfoPanel.tsx';
const NOT_UI = 'packages/host/src/index.ts';

const GOOD = [
  '## What and why',
  '',
  'The info panel lists the catalog-portal branches.',
  '',
  '## Verification',
  '',
  'Opened a session on sprocket/catalog-portal and saw the branch list in the info panel.',
  '',
  '## Screenshots',
  '',
  '![Before](https://github.com/user-attachments/assets/0f1e2d3c-before)',
  '',
  'Agent: Claude Opus 5.5 in Claude Code',
].join('\n');

/** The problems' first words, enough to tell which rule spoke. */
function rules(pullRequest) {
  return evidenceProblems(pullRequest).map((problem) => {
    if (problem.includes('Verification')) return 'verification';
    if (problem.includes('screenshot')) return 'screenshots';
    if (problem.includes('Agent:')) return 'agent';
    return problem;
  });
}

test('a description with every section has no problem', () => {
  assert.deepEqual(evidenceProblems({ body: GOOD, files: [UI, NOT_UI] }), []);
});

test('the template left as it is fails every rule', () => {
  const template = readFileSync(new URL('../pull_request_template.md', import.meta.url), 'utf8');
  assert.deepEqual(rules({ body: template, files: [UI] }), [
    'verification',
    'screenshots',
    'agent',
  ]);
});

test('an empty description, or none, fails the rules that apply', () => {
  assert.deepEqual(rules({ body: '', files: [NOT_UI] }), ['verification', 'agent']);
  assert.deepEqual(rules({ body: null, files: [UI] }), ['verification', 'screenshots', 'agent']);
});

test('HTML comments do not count, an unclosed one hides the rest', () => {
  const body = [
    '## Verification',
    '<!-- Say what you ran and what you saw. -->',
    '<!-- ![example](https://github.com/user-attachments/assets/example) -->',
    'Agent: <!-- e.g. Claude Opus 5.5 in Claude Code -->',
  ].join('\n');
  assert.deepEqual(rules({ body, files: [UI] }), ['verification', 'screenshots', 'agent']);
  const unclosed = GOOD.replace('## Verification', '<!-- ## Verification');
  assert.deepEqual(rules({ body: unclosed, files: [UI] }), [
    'verification',
    'screenshots',
    'agent',
  ]);
});

test('Windows line endings read the same', () => {
  assert.deepEqual(evidenceProblems({ body: GOOD.replaceAll('\n', '\r\n'), files: [UI] }), []);
});

test('the Verification section ends at the next heading of its level or higher', () => {
  const body = (verification) =>
    `## Verification\n${verification}\n## Screenshots\nNone.\nAgent: none`;
  assert.deepEqual(rules({ body: body(''), files: [] }), ['verification']);
  assert.deepEqual(
    rules({ body: body('### Unit\nRan the desktop tests: 412 passed.'), files: [] }),
    [],
  );
  assert.deepEqual(
    rules({ body: '# Verification\nClicked through it.\nAgent: none', files: [] }),
    [],
  );
  assert.deepEqual(
    rules({ body: '### verification:\n- Ran it and saw the list.\nAgent: none', files: [] }),
    [],
  );
});

test('a "#" in a fenced code block is no heading', () => {
  const body = [
    '## Verification',
    '```sh',
    '# the unit tests',
    'pnpm --filter consola test',
    '```',
    '## Notes',
    'Agent: none',
  ].join('\n');
  assert.deepEqual(evidenceProblems({ body, files: [] }), []);
  assert.deepEqual(
    rules({ body: '## Notes\n```\n## Verification\nran\n```\nAgent: none', files: [] }),
    ['verification'],
  );
});

test('a Tests or Testing section counts as the Verification section', () => {
  for (const heading of ['## Tests', '## Testing', '### Tests']) {
    assert.deepEqual(
      evidenceProblems({
        body: `${heading}\nRan the browser test and saw the row.\nAgent: none`,
        files: [],
      }),
      [],
    );
  }
  assert.deepEqual(rules({ body: '## Tests\nTests pass\nAgent: none', files: [] }), [
    'verification',
  ]);
});

test('a Verification section that only says the tests pass is refused', () => {
  for (const claim of ['Tests pass', '- All tests passed.', 'CI is green ✅', 'tests: passing']) {
    assert.deepEqual(
      rules({ body: `## Verification\n${claim}\nAgent: none`, files: [] }),
      ['verification'],
      claim,
    );
  }
  for (const evidence of [
    '`pnpm --filter consola test` passes, and the panel shows the list.',
    'Tests pass, and I opened the info panel and saw three rows.',
    'I could not run the E2E suite: no macOS machine.',
  ]) {
    assert.deepEqual(
      evidenceProblems({ body: `## Verification\n${evidence}\nAgent: none`, files: [] }),
      [],
      evidence,
    );
  }
});

test('a UI change needs a picture or a video, in any of the forms GitHub draws', () => {
  const base = '## Verification\nLooked at it.\nAgent: none\n';
  assert.deepEqual(rules({ body: base, files: [UI] }), ['screenshots']);
  for (const media of [
    '![after](https://github.com/user-attachments/assets/abc)',
    '![after][1]\n\n[1]: https://example.com/after.png',
    '<img width="700" alt="After" src="https://example.com/after.png">',
    '<IMG src="after.png">',
    '<video src="https://example.com/move.mp4"></video>',
    'https://github.com/user-attachments/assets/4b0c1c9a-0000-4000-8000-000000000000',
  ]) {
    assert.deepEqual(evidenceProblems({ body: base + media, files: [UI] }), [], media);
  }
});

test('a UI change with no picture passes when it says "No visual change"', () => {
  const body = (screenshots) =>
    `## Verification\nRan it.\n## Screenshots\n${screenshots}\nAgent: none`;
  for (const words of [
    'No visual change.',
    'No visual changes: a prop is renamed.',
    '**no visual change**',
  ]) {
    assert.deepEqual(evidenceProblems({ body: body(words), files: [UI] }), [], words);
  }
  // Captions with no picture, or other words, are no answer.
  for (const words of ['', 'From the E2E run.', 'Piano visual change', 'Nothing much.']) {
    assert.deepEqual(rules({ body: body(words), files: [UI] }), ['screenshots'], words);
  }
});

test('the screenshots problem names a UI file and counts the rest', () => {
  const [problem] = evidenceProblems({
    body: '## Verification\nRan it.\nAgent: none',
    files: [
      NOT_UI,
      UI,
      'apps/cloud-web/src/styles.css',
      'packages/conversation-ui/src/Timeline.tsx',
    ],
  });
  assert.match(
    problem,
    /`apps\/desktop\/src\/renderer\/components\/InfoPanel\/InfoPanel\.tsx` and 2 more/,
  );
});

test('UI files are .tsx and .css under the folders that draw screens, tests aside', () => {
  for (const path of [
    'apps/desktop/src/renderer/App.tsx',
    'apps/desktop/src/renderer/styles/theme.css',
    'apps/cloud-web/src/adapters/ui/FactoryPage.tsx',
    'packages/conversation-ui/src/Composer.tsx',
    'apps/website/src/Hero.tsx',
    'apps/website/demo/DemoFrame.tsx',
  ]) {
    assert.equal(isUiFile(path), true, path);
  }
  for (const path of [
    'apps/desktop/src/renderer/infoPanel/sideChatLines.ts',
    'apps/desktop/src/renderer/components/InfoPanel/SideChatsSection.browser.test.tsx',
    'apps/desktop/src/renderer/hooks/useThing.test.tsx',
    'apps/desktop/src/renderer/testing/conversation.tsx',
    'apps/website/tests/demo.spec.tsx',
    'apps/desktop/tests/e2e/side-chats.spec.ts',
    'apps/desktop/src/main/window.tsx',
    'packages/conversation-ui/README.md',
    'apps/cloud-api/src/routes/factories.tsx',
  ]) {
    assert.equal(isUiFile(path), false, path);
  }
});

test('the Agent line takes any value, "none" included, but not an empty one', () => {
  const body = (agent) => `## Verification\nRan it.\n${agent}`;
  for (const agent of [
    'Agent: none',
    'Agent: Claude Opus 5.5 in Claude Code',
    'agent: GPT-5 in Codex',
    '**Agent:** Claude Opus 5.5 in Consola',
    '- Agent: `none`',
  ]) {
    assert.deepEqual(evidenceProblems({ body: body(agent), files: [] }), [], agent);
  }
  for (const agent of ['Agent:', 'Agent:   ', 'Agent: <model and harness>', '**Agent:**']) {
    const problems = evidenceProblems({ body: body(agent), files: [] });
    assert.equal(problems.length, 1, agent);
    assert.match(problems[0], /The `Agent:` line is empty/, agent);
  }
  const [missing] = evidenceProblems({
    body: `${body('')}\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`,
    files: [],
  });
  assert.match(missing, /End the description with an `Agent:` line/);
});
