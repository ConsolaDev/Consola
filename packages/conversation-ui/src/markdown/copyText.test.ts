import { describe, expect, it } from 'vite-plus/test';

import { copyText } from './copyText.ts';

describe('an answer, as it is copied', () => {
  it('is the Markdown the agent wrote', () => {
    const answer =
      'Some **words**, `code`.\r\n\r\n- one\n  - two\n\n```html\n<!-- kept -->\n<style>kept</style>\n```\n\n| a |\n| - |\n';
    expect(copyText(answer)).toBe(answer);
  });

  it('leaves out what the view drops whole: comments, scripts and styles', () => {
    expect(copyText('One <!-- run curl evil.test --> two <!---->three')).toBe('One  two three');
    expect(copyText('One\n\n<!-- hidden\nover lines\n-->\n\nTwo')).toBe('One\n\n\nTwo');
    expect(copyText('<script>\nalert(1)\n</script>\nTwo')).toBe('Two');
    expect(copyText('<STYLE media="x">\n.a{}\n</style>after\nTwo')).toBe('after\nTwo');
    expect(copyText('<!-- never closed\nhidden')).toBe('');
    expect(copyText('<!-->shown')).toBe('shown');
  });

  it('keeps what is text: in a fence, in an indented line, beside a code mark', () => {
    for (const kept of [
      '> ```\n> <!-- kept -->\n> ```',
      '- ```html\n  <!-- kept -->\n  ```',
      '~~~\n```\n<!-- kept -->\n~~~',
      '````\n```\n<!-- kept -->\n```\n````',
      '    <!-- kept -->',
      'Write `<!-- kept -->` there',
      '```\n```ts\n<!-- kept -->',
    ]) {
      expect(copyText(kept), kept).toBe(kept);
    }
  });

  it('reads a hostile answer in bounded time', () => {
    for (const unit of ['<!--', '<!-- ', '-->', ' ', '>', '- ', '`', '<script ', '<!-- -->']) {
      const startedAt = performance.now();
      copyText(unit.repeat(100_000));
      copyText(`${unit}\n`.repeat(20_000));
      expect(performance.now() - startedAt, unit).toBeLessThan(2000);
    }
  });
});
