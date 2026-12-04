/**
 * The states of a work log, as its dev page draws them: a turn under way, a finished one, a failed
 * one, a stopped one, a group and its rows, every state of a command's output, and images.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';

import {
  answer,
  approval,
  at,
  checkpoint,
  command,
  compaction,
  edit,
  failure,
  prompt,
  question,
  readFile,
  readImage,
  requestOf,
  run,
  RUN_1,
  RUN_2,
  stopResult,
  subagent,
  thought,
  threadOf,
  todos,
  tool,
  withRequests,
  WORKSPACE_ROOT,
} from './turns.ts';

/** What a command's whole output is, by its item. */
export const WHOLE_OUTPUTS = new Map<string, string>([
  [
    'find-sleeps',
    [
      'src/catalog/search.test.ts',
      'src/catalog/index.test.ts',
      'src/catalog/filters/facets.test.ts',
      'src/renderer/components/native-chat/host-access/NativeChatSignInRow.tsx',
      'src/shared/clock.ts',
    ].join('\n'),
  ],
  [
    'run-suite',
    '\u001B[1m RUN \u001B[0m v5.1.1\n\n \u001B[32m✓\u001B[0m src/catalog/index.test.ts \u001B[2m(8 tests)\u001B[0m\n \u001B[31m✗\u001B[0m src/catalog/search.test.ts \u001B[2m(3 tests)\u001B[0m\n   \u001B[31m→ expected 2 to be 3\u001B[0m\n\n Test Files  \u001B[31m1 failed\u001B[0m | \u001B[32m1 passed\u001B[0m\n',
  ],
  ['silent', ''],
  [
    'long',
    Array.from({ length: 400 }, (_, line) => `line ${line + 1} of what it printed`).join('\n'),
  ],
]);

const whole = (item: OrchestrationV2TurnItem, more: object): OrchestrationV2TurnItem =>
  ({ ...item, outputOmitted: undefined, ...more }) as OrchestrationV2TurnItem;

const EDIT = edit('edit-search', `${WORKSPACE_ROOT}/src/catalog/search.test.ts`, {
  at: 40,
  additions: 2,
  deletions: 1,
});
const TICKET = tool('ticket', 'mcp__sprocket__lookup_ticket', { ticket: 'CAT-42', full: true });

/** Items whole, as a host answers them. */
export const WHOLE_ITEMS = new Map<string, OrchestrationV2TurnItem>([
  [
    'edit-search',
    whole(EDIT, {
      diffStr:
        '--- a/src/catalog/search.test.ts\n+++ b/src/catalog/search.test.ts\n@@ -10,4 +10,5 @@ describe("search", () => {\n   const results = await search("bolts");\n-  await sleep(1000);\n+  await clock.advance(1000);\n+  expect(results).toHaveLength(3);\n   done();\n',
    }),
  ],
  [
    'ticket',
    whole(TICKET, {
      output: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ id: 'CAT-42', title: 'The search test is flaky' }, null, 2),
          },
        ],
      },
    }),
  ],
]);

const ASK = 'Fix the flaky test in catalog-portal, and look at how the other suites wait.';

const firstSteps = [
  answer('say-1', 'I’ll look at the test and at the suites beside it.', { at: 2 }),
  tool('skill', 'Skill', { skill: 'test-driven-development' }, { at: 3 }),
  command('a1', `cd ${WORKSPACE_ROOT} && git status --short`, { at: 4 }),
  command('a2', 'git log --oneline -5', { at: 5 }),
  answer('say-2', 'The test waits on a real timer, so I’ll build on the test clock.', { at: 8 }),
  command('b1', `cd ${WORKSPACE_ROOT} && grep -rn "sleep(" src`, {
    at: 9,
    title: 'Find the tests that sleep',
  }),
  command('b2', 'pnpm test', { at: 12, title: 'Run the suite once' }),
  command('b3', 'cat src/shared/clock.ts', { at: 15, title: 'Read the test clock' }),
];

const groupSteps = [
  command(
    'find-sleeps',
    `cd ${WORKSPACE_ROOT} && grep -rlniE "sleep\\(|setTimeout" -I --include="*.ts" --include="*.tsx" src | head -80`,
    {
      at: 20,
      title: 'Find the tests that sleep',
    },
  ),
  thought(
    'why',
    'The failure only shows on a **slow** machine, so the timer is the suspect. I will read the clock next.',
    { at: 22 },
  ),
  readFile('read-clock', `${WORKSPACE_ROOT}/src/shared/clock.ts`, { at: 24 }),
  command(
    'plain',
    `cd ${WORKSPACE_ROOT}/packages && sed -n 10,60p /Users/ada/code/sprocket/tools/shared/clock/index.ts`,
    {
      at: 26,
    },
  ),
  tool('search', 'Grep', { pattern: 'advance(', path: `${WORKSPACE_ROOT}/src` }, { at: 28 }),
  EDIT,
  { ...TICKET, startedAt: at(44) },
  command('run-suite', 'pnpm --filter catalog-portal test', {
    at: 50,
    status: 'failed',
    exitCode: 1,
    title: 'Run the search suite',
  }),
];

const now = () => Math.floor((Date.now() - at(0).epochMilliseconds) / 1000);

/** The turn real Claude records in its own order, so many seconds ago. */
const clockTurn = (ago: number) => {
  const from = now() - ago;
  const find = (status: 'running' | 'failed' = 'running') =>
    command(
      'quiet-find',
      String.raw`find /Users/ada/code /private/tmp \( -name node_modules -o -name .git \) -prune -o -path "*/src/clock.js" -print 2>/dev/null | head -20`,
      {
        at: from + 4,
        title: 'Search more widely for src/clock.js',
        status,
        native: 'toolu_find',
      },
    );
  return {
    from,
    find,
    opening: [
      prompt('ask', 'Fix src/clock.js and src/search.js so node test.js passes.', { at: from }),
      thought(
        'why',
        'I can’t find the files in the current directory, so I’m widening the search to the wider workspace. I’ll start with the code folder.',
        { at: from + 1, until: from + 3 },
      ),
    ],
    mayFind: (status: 'waiting' | 'completed') =>
      approval('may-find', status, {
        at: from + 4,
        native: 'toolu_find',
        prompt: 'find /Users/ada/code /private/tmp -path "*/src/clock.js" -print | head -20',
      }),
    runs: [run(RUN_1, 'running', { from })],
  };
};

interface State {
  readonly live: boolean;
  readonly make: () => OrchestrationV2ThreadProjection;
  /** What comes after it, one change at a time. */
  readonly next?: ReadonlyArray<() => OrchestrationV2ThreadProjection>;
}

/** The owner's turn, from its first step to its end: how many steps ended, and what runs then. */
const slowTurn = (done: number, running: boolean, ending?: 'says' | 'over') => () => {
  const from = now() - 29;
  const titles = ['Run the slow script', 'Run the tests', 'Read the report', 'List what changed'];
  const steps = titles.slice(0, done + (running ? 1 : 0)).map((title, index) =>
    command(`slow-${index}`, index === 0 ? 'sh slow.sh' : `node step-${index}.js`, {
      at: from + 12 + index * 3,
      until: from + 14 + index * 3,
      title,
      status: index < done ? 'completed' : 'running',
      ...(index < done ? { output: 'first line\nsecond line\nthird line' } : {}),
    }),
  );
  const words = answer('end', 'Both ran, and the tests pass.', {
    at: from + 27,
    streaming: ending === 'says',
    status: ending === 'says' ? 'running' : 'completed',
  });
  return threadOf(
    [
      prompt('ask', 'Run sh slow.sh in the foreground, then node test.js.', { at: from }),
      thought(
        'why',
        'I’m going to run sh slow.sh in the foreground and then node test.js. If it fails, I will read its report.',
        { at: from + 2, until: from + 4 },
      ),
      ...steps,
      ...(ending === undefined ? [] : [words]),
    ],
    [
      ending === 'over'
        ? run(RUN_1, 'completed', { from, to: from + 29 })
        : run(RUN_1, 'running', { from }),
    ],
  );
};

export const STATES = {
  live: {
    live: true,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          answer('say-3', 'Next: what the clock does when the suite runs.', { at: 18 }),
          thought(
            'live-thought',
            'I’m checking how the test clock advances, starting with the search suite. Then the rest.',
            { at: 30 },
          ),
          command('live-run', 'pnpm --filter catalog-portal test --watch=false', {
            at: 31,
            status: 'running',
            title: 'Run the search suite with the test clock',
          }),
        ],
        [run(RUN_1, 'running', { from: now() - 252 })],
      ),
  },
  inPlace: {
    live: true,
    make: slowTurn(0, true),
    next: [
      slowTurn(1, false),
      slowTurn(1, true),
      slowTurn(2, false),
      slowTurn(3, true),
      slowTurn(4, false, 'says'),
      slowTurn(4, false, 'over'),
    ],
  },
  doneAndRunning: { live: true, make: slowTurn(2, true) },
  fifteenAndRunning: {
    live: true,
    make: () => {
      const { from, opening, runs } = clockTurn(90);
      const done = Array.from({ length: 15 }, (_, index) =>
        command(`done-${index}`, `node part-${index + 1}.js`, {
          at: from + 5 + index * 4,
          title: `Check part ${index + 1}`,
          output: 'ok',
        }),
      );
      const running = command('quiet-last', 'node test.js', {
        at: from + 70,
        title: 'Run the tests',
        status: 'running',
      });
      return threadOf([...opening, ...done, running], runs);
    },
  },
  settled: { live: true, make: slowTurn(4, false, 'says'), next: [slowTurn(4, false, 'over')] },
  manyRunning: {
    live: true,
    make: () => {
      const { from, opening, runs } = clockTurn(80);
      const titles = ['Lint', 'Types', 'Unit tests', 'Browser tests', 'Build', 'Docs'];
      return threadOf(
        [
          ...opening,
          command('a1', 'git status', { at: from + 5, title: 'Look at what changed', output: 'M' }),
          command('a2', 'pnpm install', { at: from + 6, title: 'Install', output: 'Done' }),
          ...titles.map((title, index) =>
            command(`quiet-${index}`, `pnpm ${title}`, {
              at: from + 10 + index * 5,
              title,
              status: 'running',
            }),
          ),
        ],
        runs,
      );
    },
  },
  waitingApproval: {
    live: true,
    make: () => {
      const { opening, find, mayFind, runs } = clockTurn(139);
      return withRequests(
        threadOf([...opening, find(), mayFind('waiting')], runs),
        requestOf('may-find'),
      );
    },
  },
  approvedRunning: {
    live: true,
    make: () => {
      const { from, opening, find, mayFind, runs } = clockTurn(139);
      return withRequests(
        threadOf([...opening, find(), mayFind('completed')], runs),
        requestOf('may-find', 'accept', from + 36),
      );
    },
  },
  runningAndWaiting: {
    live: true,
    make: () => {
      const { from, opening, find, mayFind, runs } = clockTurn(139);
      const suite = command('quiet-suite', 'node test.js', {
        at: from + 90,
        title: 'Run the tests',
        status: 'running',
        native: 'toolu_suite',
      });
      const maySuite = approval('may-suite', 'waiting', {
        at: from + 90,
        native: 'toolu_suite',
        prompt: 'node test.js',
      });
      return withRequests(
        threadOf([...opening, find(), mayFind('completed'), suite, maySuite], runs),
        requestOf('may-find', 'accept', from + 36),
        requestOf('may-suite'),
      );
    },
  },
  declined: {
    live: true,
    make: () => {
      const { from, opening, find, mayFind, runs } = clockTurn(60);
      const clock = edit('edit-clock', `${WORKSPACE_ROOT}/src/clock.js`, {
        at: from + 30,
        status: 'running',
      });
      return withRequests(
        threadOf([...opening, find('failed'), mayFind('completed'), clock], runs),
        requestOf('may-find', 'decline', from + 20),
      );
    },
  },
  twoRunning: {
    live: true,
    make: () => {
      const { from, opening, runs } = clockTurn(80);
      const running = (id: string, title: string, after: number) =>
        command(id, 'node test.js', { at: from + after, title, status: 'running' });
      return threadOf(
        [
          ...opening,
          command('a1', 'git status', {
            at: from + 5,
            title: 'Look at what changed',
            output: 'nothing to commit, working tree clean',
          }),
          running('quiet-one', 'Run the clock tests', 12),
          running('two', 'Run the search tests', 40),
        ],
        runs,
      );
    },
  },
  betweenSteps: {
    live: true,
    make: () => {
      const { from, opening, runs } = clockTurn(80);
      return threadOf(
        [
          ...opening,
          command('a1', 'git status', {
            at: from + 5,
            title: 'Look at what changed',
            output: 'nothing to commit, working tree clean',
          }),
          readFile('read', `${WORKSPACE_ROOT}/src/clock.js`, { at: from + 50, until: from + 51 }),
        ],
        runs,
      );
    },
  },
  subagentsRunning: {
    live: true,
    make: () => {
      const { from, opening, runs } = clockTurn(80);
      return threadOf(
        [
          ...opening,
          subagent('child-1', 'Find sleeping tests', {
            at: from + 10,
            status: 'running',
            progress: 'Read 12 files',
          }),
          subagent('child-2', 'Find timers', { at: from + 12, status: 'running' }),
          subagent('child-3', 'Find waits', { at: from + 12, result: 'None.' }),
        ],
        runs,
      );
    },
  },
  thinking: {
    live: true,
    make: () =>
      threadOf(
        [prompt('ask', ASK), answer('say-1', 'I’ll look at the test first.', { at: 2 })],
        [run(RUN_1, 'running', { from: now() - 5 })],
      ),
  },
  asking: {
    live: true,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          todos('list', [
            ['Find the flaky test', 'completed'],
            ['Use the test clock', 'running'],
            ['Run the suite ten times', 'pending'],
          ]),
          question('answered', 'Only catalog-portal'),
          subagent('child-1', 'Subagent: Find sleeping tests', {
            status: 'running',
            progress: 'Read 12 files',
          }),
          subagent('child-2', 'Find timers', {
            result: 'Two tests sleep: `search.test.ts` and `index.test.ts`.',
          }),
          approval('may-i', 'waiting'),
        ],
        [run(RUN_1, 'waiting', { from: now() - 95 })],
      ),
  },
  finished: {
    live: false,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          ...groupSteps,
          answer(
            'end',
            'The search test no longer waits on a real timer: it moves the **test clock** by hand, and passes ten times in a row.',
            { at: 760 },
          ),
          checkpoint('changed', [
            'src/catalog/search.test.ts',
            'src/catalog/index.test.ts',
            'src/shared/clock.ts',
            'src/catalog/filters/facets.test.ts',
          ]),
          prompt('ask-2', 'Thanks. And the docs?', { run: RUN_2, at: 800 }),
          answer('end-2', 'They already say so.', { run: RUN_2, at: 805 }),
        ],
        [
          run(RUN_1, 'completed', { from: 0, to: 760 }),
          run(RUN_2, 'completed', { ordinal: 2, from: 800, to: 805 }),
        ],
      ),
  },
  steered: {
    live: false,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          prompt('steer', 'Leave the docs alone.', { steer: true, at: 300 }),
          ...groupSteps,
          compaction('compacted', { at: 500 }),
          answer('end', 'Done, and the docs are as they were.', { at: 760 }),
        ],
        [run(RUN_1, 'completed', { from: 0, to: 760 })],
      ),
  },
  failed: {
    live: false,
    make: () =>
      threadOf(
        [prompt('ask', ASK), ...firstSteps.slice(0, 4), failure('broke', { at: 20 })],
        [run(RUN_1, 'failed', { from: 0, to: 20 })],
      ),
  },
  stopped: {
    live: false,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          command('cut', 'pnpm test', { at: 60, status: 'interrupted', title: 'Run it again' }),
          stopResult('stop', { at: 61 }),
        ],
        [run(RUN_1, 'interrupted', { from: 0, to: 61 })],
      ),
  },
  stoppedBefore: {
    live: false,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          ...firstSteps,
          stopResult('stop', { at: 61 }),
          prompt('ask-2', 'Go on.', { run: RUN_2, at: 100 }),
          answer('end', 'Done.', { run: RUN_2, at: 110 }),
        ],
        [
          run(RUN_1, 'interrupted', { from: 0, to: 125 }),
          run(RUN_2, 'completed', { ordinal: 2, from: 126, to: 130 }),
        ],
      ),
  },
  group: {
    live: true,
    make: () =>
      threadOf(
        [
          prompt('ask', ASK),
          answer('say', 'Looking.', { at: 2 }),
          ...groupSteps,
          approval('may-i', 'waiting'),
        ],
        [run(RUN_1, 'waiting', { from: now() - 95 })],
      ),
  },
  outputs: {
    live: false,
    make: () =>
      threadOf(
        [
          prompt('ask', 'Show me every state of an output.'),
          command('run-suite', 'pnpm test', {
            status: 'failed',
            exitCode: 1,
            title: 'In its colours',
          }),
          command('silent', 'true', { title: 'No output' }),
          command('loading', 'true', { title: 'Still loading' }),
          command('cannot-load', 'true', { title: 'Could not load' }),
          command('long', 'seq 400', { title: 'Long' }),
          tool('gone', 'lookup', { id: 1 }, { title: 'No longer there' }),
          tool('unreadable', 'lookup', { id: 2 }, { title: 'Could not be read' }),
          failure('broke', { at: 20 }),
        ],
        [run(RUN_1, 'failed', { from: 0, to: 20 })],
      ),
  },
  images: {
    live: true,
    make: () =>
      threadOf(
        [
          prompt('ask', 'What do the screenshots show?'),
          readImage('image-dark', '/tmp/shots/search-dark.png'),
          readImage('image-light', '/tmp/shots/search-light.png'),
          readImage('image-broken', '/tmp/shots/broken.png'),
          readImage('image-slow', '/tmp/shots/slow.png'),
          answer('end', 'The search page, dark and light.', { at: 9 }),
        ],
        [run(RUN_1, 'running', { from: now() - 12 })],
      ),
  },
} satisfies Record<string, State>;

export type StateName = keyof typeof STATES;
