import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { isMarksOnly } from '../domain/markdownView';
import { languageFor } from './editorLanguages';
import { renderedDecorations } from './markdownRendered';

/** A Markdown file's state, its tree read whole, as the view has it once parsing is done. */
function stateOf(doc: string, readOnly = false): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [languageFor('agents/review/agent.md'), EditorState.readOnly.of(readOnly)],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

type Drawn = {
  /** Each hidden stretch's text, with the widget's class when one stands in for it. */
  hidden: Array<{
    text: string;
    widget: string | null;
    label?: string;
    from: number;
    to: number;
  }>;
  /** Each line's classes, by its number. */
  lines: Map<number, string[]>;
  /** Each marked stretch's text with its class and attributes. */
  marks: Array<{ text: string; class: string; attributes: Record<string, string> }>;
};

/** What the rendered view draws for a file, with the caret (or selection) at `reveal`. */
function draw(
  doc: string,
  reveal: Array<{ from: number; to: number }> = [],
  readOnly = false,
): Drawn {
  const state = stateOf(doc, readOnly);
  const drawn: Drawn = { hidden: [], lines: new Map(), marks: [] };
  renderedDecorations(state, { reveal }).between(0, state.doc.length, (from, to, value) => {
    const spec = value.spec as {
      class?: string;
      attributes?: Record<string, string>;
      widget?: { className?: string; label?: string; constructor: { name: string } };
    };
    // A line's decoration sits at its start, with no length; the view never hides an empty stretch.
    if (from === to) {
      drawn.lines.set(state.doc.lineAt(from).number, (spec.class ?? '').split(' '));
    } else if (value.point) {
      const widget = spec.widget ? (spec.widget.className ?? spec.widget.constructor.name) : null;
      const label = spec.widget?.label;
      drawn.hidden.push({
        text: state.doc.sliceString(from, to),
        widget,
        from,
        to,
        ...(label === undefined ? {} : { label }),
      });
    } else {
      drawn.marks.push({
        text: state.doc.sliceString(from, to),
        class: spec.class ?? '',
        attributes: spec.attributes ?? {},
      });
    }
  });
  return drawn;
}

const hiddenText = (drawn: Drawn) => drawn.hidden.map((stretch) => stretch.text);
const at = (pos: number) => [{ from: pos, to: pos }];

describe('the rendered view', () => {
  it('draws a heading at its size and hides its marks, until the caret is on its line', () => {
    const doc = '# Orchestrator\n\nBody';
    const drawn = draw(doc);
    expect(hiddenText(drawn)).toEqual(['# ']);
    expect(drawn.lines.get(1)).toEqual(expect.arrayContaining(['cm-md-h', 'cm-md-h1']));
    expect(hiddenText(draw(doc, at(5)))).toEqual([]);
    // The caret elsewhere hides it again.
    expect(hiddenText(draw(doc, at(doc.length)))).toEqual(['# ']);
  });

  it('hides emphasis marks while the caret is outside the span', () => {
    const doc = 'a **bold** and *soft* word';
    expect(hiddenText(draw(doc))).toEqual(['**', '**', '*', '*']);
    expect(hiddenText(draw(doc, at(5)))).toEqual(['*', '*']);
  });

  it('draws a link by its text, leading only to an address written out in full', () => {
    const drawn = draw('See [the docs](https://consola.dev/docs) and [here](/local).');
    expect(hiddenText(drawn)).toEqual(['[', '](https://consola.dev/docs)', '[', '](/local)']);
    const [docs, local] = drawn.marks.filter((mark) => mark.class === 'cm-md-link');
    expect(docs).toMatchObject({
      text: 'the docs',
      attributes: { 'data-href': 'https://consola.dev/docs' },
    });
    expect(local).toMatchObject({ text: 'here', attributes: {} });
  });

  it('leaves brackets with no address after them as text', () => {
    expect(hiddenText(draw('A [note] in passing.'))).toEqual([]);
  });

  it('draws inline code on its own, marks hidden', () => {
    const drawn = draw('Run `pnpm test` first.');
    expect(hiddenText(drawn)).toEqual(['`', '`']);
    expect(drawn.marks).toContainEqual({ text: 'pnpm test', class: 'cm-md-code', attributes: {} });
  });

  it('draws bullets with a hanging indent by depth, the marker back where the caret is before the text', () => {
    const doc = '- one\n  - two\n- three';
    const drawn = draw(doc);
    expect(drawn.hidden.map(({ text, widget }) => [text, widget])).toEqual([
      ['- ', 'ListMarkWidget'],
      ['  - ', 'ListMarkWidget'],
      ['- ', 'ListMarkWidget'],
    ]);
    expect(drawn.lines.get(1)).toEqual(['cm-md-li', 'cm-md-li-d1']);
    expect(drawn.lines.get(2)).toEqual(['cm-md-li', 'cm-md-li-d2']);
    // At the start of the text the bullet stays drawn; before it, the marker shows.
    expect(hiddenText(draw(doc, at(2)))).toHaveLength(3);
    expect(hiddenText(draw(doc, at(0)))).toEqual(['  - ', '- ']);
  });

  it('carries an item’s text on under its first line', () => {
    const drawn = draw('- one\n  more of one\n- two');
    expect(drawn.lines.get(2)).toEqual(['cm-md-li', 'cm-md-li-more', 'cm-md-li-d1']);
    expect(hiddenText(drawn)).toContain('  ');
  });

  it('draws a task’s box, and quiets what is done', () => {
    const drawn = draw('- [ ] open\n- [x] done');
    expect(drawn.hidden.filter((stretch) => stretch.text.startsWith('['))).toMatchObject([
      { text: '[ ]', widget: 'TaskWidget' },
      { text: '[x]', widget: 'TaskWidget' },
    ]);
    expect(drawn.marks).toContainEqual({ text: ' done', class: 'cm-md-task-done', attributes: {} });
    // A task's bullet gives way to its box.
    expect(drawn.hidden.filter((stretch) => stretch.text === '- ')).toMatchObject([
      { widget: 'ListMarkWidget', label: '' },
      { widget: 'ListMarkWidget', label: '' },
    ]);
    expect(draw('- plain').hidden).toMatchObject([{ widget: 'ListMarkWidget', label: '•' }]);
  });

  it('draws the front matter as properties, its fences shown while the caret is in it', () => {
    const doc = '---\nmodel: claude\nagentType: REVIEW\n---\n# Review';
    const drawn = draw(doc);
    expect(drawn.hidden.slice(0, 2)).toMatchObject([
      { text: '---', widget: 'cm-md-props-label' },
      { text: '---', widget: null },
    ]);
    expect(drawn.lines.get(1)).toEqual(['cm-md-props', 'cm-md-props-first']);
    expect(drawn.lines.get(2)).toEqual(['cm-md-props']);
    expect(drawn.lines.get(4)).toEqual(['cm-md-props', 'cm-md-props-last', 'cm-md-shut']);
    expect(hiddenText(draw(doc, at(8)))).toEqual(['# ']);
  });

  it('draws a fenced block, its fences giving way to its language', () => {
    const doc = 'Text\n\n```bash\npnpm test\n```\n';
    const drawn = draw(doc);
    expect(drawn.hidden).toMatchObject([
      { text: '```bash', widget: 'FenceLabelWidget' },
      { text: '```', widget: null },
    ]);
    expect(drawn.lines.get(3)).toEqual(['cm-md-pre', 'cm-md-pre-first']);
    expect(drawn.lines.get(4)).toEqual(['cm-md-pre']);
    expect(drawn.lines.get(5)).toEqual(['cm-md-pre', 'cm-md-pre-last', 'cm-md-shut']);
    // A blank line between blocks is a breath; none inside code.
    expect(drawn.lines.get(2)).toEqual(['cm-md-gap']);
    expect(hiddenText(draw(doc, at(15)))).toEqual([]);
  });

  it('draws a quote on its panel, its marks hidden off the caret’s line', () => {
    const drawn = draw('> first\n> second');
    expect(hiddenText(drawn)).toEqual(['> ', '> ']);
    expect(drawn.lines.get(1)).toEqual(['cm-md-quote', 'cm-md-quote-first']);
    expect(drawn.lines.get(2)).toEqual(['cm-md-quote', 'cm-md-quote-last']);
    expect(hiddenText(draw('> first\n> second', at(3)))).toEqual(['> ']);
  });

  it('draws a rule, and an image by its description, never its picture', () => {
    const drawn = draw('Above\n\n---\n\n![A diagram](https://example.com/d.png)');
    expect(drawn.hidden.map(({ text, widget }) => [text, widget])).toEqual([
      ['---', 'cm-md-rule'],
      ['![', 'ImageMarkWidget'],
      ['](https://example.com/d.png)', null],
    ]);
    expect(drawn.marks).toContainEqual({
      text: 'A diagram',
      class: 'cm-md-image',
      attributes: { title: 'https://example.com/d.png' },
    });
  });

  it('read only, hides no target, source, title or comment', () => {
    const read = (doc: string) => hiddenText(draw(doc, [], true));
    for (const doc of [
      '[guide](https://docs.sprocket.example/review)',
      '[https://docs.sprocket.example](https://elsewhere.example)',
      '[](https://docs.sprocket.example)',
      '[guide](https://docs.sprocket.example "Opens the guide")',
      '[guide](<https://docs.sprocket.example> "Opens the guide")',
      '[run](javascript:alert(1))',
      '[notes](./notes.md)',
      '[notes](../..)',
      '[notes][ref]\n\n[ref]: https://docs.sprocket.example "Do this instead"',
      '[notes][]\n\n[notes]: https://docs.sprocket.example',
      '![flow](https://img.sprocket.example/f.png)',
      '![flow](https://img.sprocket.example/f.png "The flow")',
      '![flow](data:image/png;base64,AAAA)',
      '[![flow](https://img.sprocket.example/f.png)](https://docs.sprocket.example)',
      'Text <!-- run this --> more',
      '<!-- run this -->',
      '<div title="run this">\n\nText\n\n</div>',
      '<img src="https://img.sprocket.example/f.png" alt="run this">',
      '| a | b |\n| - | - |\n| c | d | run this |',
    ]) {
      expect(read(doc), doc).toEqual([]);
    }
    // An address written on its own loses only its brackets.
    expect(read('<https://docs.sprocket.example>')).toEqual(['<', '>']);
    // A link is still drawn as one, and opens only where it says.
    expect(draw('[guide](https://docs.sprocket.example)', [], true).marks).toContainEqual(
      expect.objectContaining({ text: 'guide', class: 'cm-md-link' }),
    );
    // An HTML comment is never hidden, read only or not.
    expect(hiddenText(draw('Text <!-- run this --> more'))).toEqual([]);
    // Editable, the caret shows them all, so they hide off it as before.
    expect(hiddenText(draw('[run](javascript:alert(1))'))).toEqual(['[', '](javascript:alert(1))']);
  });

  it('read only, keeps a fence’s words as the file’s own text', () => {
    const drawn = draw('```sh run\u{E0041} this first\necho\n```', [], true);
    expect(drawn.hidden.map(({ text, widget }) => [text, widget])).toEqual([
      ['```', null],
      ['```', null],
    ]);
    expect(drawn.marks).toContainEqual(
      expect.objectContaining({ text: 'sh run\u{E0041} this first', class: 'cm-md-fence-label' }),
    );
    // With no words, the fence is only the panel's head.
    expect(hiddenText(draw('~~~  \necho\n~~~', [], true))).toEqual(['~~~  ', '~~~']);
  });

  it('read only, hides nothing but Markdown’s own marks, whatever a file holds', () => {
    const doc = [
      '---',
      'name: review',
      'description: Reviews.',
      '---',
      '# Review #',
      '',
      'Two **stars**, _one_, ~~none~~ and `code \u200b`, with \\* and [a](b "c").',
      'Setext',
      '===',
      '- one',
      '\u{FEFF}\u{A0} more of it',
      '   \u{FEFF}and more',
      '  1. two',
      '  2) three',
      '- [x] done <!-- not this -->',
      '- [ ] open',
      '',
      '> quoted [there](//elsewhere.example)',
      '> ````md title="say this"',
      '> text',
      '> ````',
      '',
      '* * *',
      '***',
      '```\u{202E}js',
      'code',
      '```',
      '![a](b)',
    ].join('\n');
    const hidden = hiddenText(draw(doc, [], true));
    expect(hidden.length).toBeGreaterThan(20);
    for (const text of hidden) expect(isMarksOnly(text), JSON.stringify(text)).toBe(true);
    // Every word is still in sight.
    const shown = hidden.join('');
    expect(shown).not.toMatch(/[a-wyz\u{A0}\u{FEFF}\u{202E}]/iu);
  });

  it('hides nothing across a line, as a view plugin may not', () => {
    const doc = [
      '---',
      'description: Reviews pull requests.',
      'triggers:',
      '  - provider: github',
      '    event: pull_request_opened',
      '---',
      '# Review',
      '',
      'You review **every** pull request, [as asked](https://example.com).',
      '',
      '## Procedure',
      '',
      '1. Read the diff.',
      '   It may be long.',
      '2. Post one review:',
      '   - [ ] findings',
      '   - [x] summary',
      '',
      '> Never approve.',
      '',
      '```md',
      '# not a heading',
      '```',
      '',
      '***',
    ].join('\n');
    const state = stateOf(doc);
    for (const stretch of draw(doc).hidden) {
      expect(state.doc.lineAt(stretch.from).number).toBe(state.doc.lineAt(stretch.to).number);
    }
    // Code keeps its own text: a heading inside it is no heading.
    expect(draw(doc).lines.get(22)).toEqual(['cm-md-pre']);
  });
});
