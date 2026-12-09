import { describe, expect, it } from 'vitest';
import {
  BROWSER_ZOOM_LEVELS,
  DEFAULT_BROWSER_ZOOM,
  findResultText,
  isBrowserZoom,
  MAX_SUGGESTIONS,
  normalizeZoom,
  stepZoom,
  suggestFromHistory,
  zoomPercent,
} from './browserTools';

const entry = (url: string, title: string, at: number) => ({ url, title, at });

describe('the zoom levels', () => {
  it("are t3code's seventeen, from 25% to 500%, with 100% among them", () => {
    expect(BROWSER_ZOOM_LEVELS).toEqual([
      0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
    ]);
    expect(BROWSER_ZOOM_LEVELS).toContain(DEFAULT_BROWSER_ZOOM);
  });

  it('accept only a level as a setting', () => {
    expect(isBrowserZoom(1.25)).toBe(true);
    expect(isBrowserZoom(1.2)).toBe(false);
    expect(isBrowserZoom('1.25')).toBe(false);
    expect(isBrowserZoom(Number.NaN)).toBe(false);
  });

  it('read a stored factor as the nearest level, and anything else as 100%', () => {
    expect(normalizeZoom(1.24)).toBe(1.25);
    expect(normalizeZoom(0.1)).toBe(0.25);
    expect(normalizeZoom(9)).toBe(5);
    expect(normalizeZoom(0)).toBe(1);
    expect(normalizeZoom(-2)).toBe(1);
    expect(normalizeZoom(Number.POSITIVE_INFINITY)).toBe(1);
    expect(normalizeZoom('2')).toBe(1);
    expect(normalizeZoom(undefined)).toBe(1);
  });
});

describe('stepZoom', () => {
  it('steps to the next level in or out, and resets to 100%', () => {
    expect(stepZoom(1, 'in')).toBe(1.1);
    expect(stepZoom(1.1, 'in')).toBe(1.25);
    expect(stepZoom(1, 'out')).toBe(0.9);
    expect(stepZoom(0.33, 'out')).toBe(0.25);
    expect(stepZoom(3, 'reset')).toBe(1);
  });

  it('walks every level in and back out', () => {
    let factor = BROWSER_ZOOM_LEVELS[0];
    const walked = [factor];
    for (let i = 1; i < BROWSER_ZOOM_LEVELS.length; i++) {
      factor = stepZoom(factor, 'in');
      walked.push(factor);
    }
    expect(walked).toEqual(BROWSER_ZOOM_LEVELS);
    for (let i = 1; i < BROWSER_ZOOM_LEVELS.length; i++) factor = stepZoom(factor, 'out');
    expect(factor).toBe(0.25);
  });

  it('stops at the ends', () => {
    expect(stepZoom(5, 'in')).toBe(5);
    expect(stepZoom(0.25, 'out')).toBe(0.25);
  });

  it('steps from a factor between levels to the level past it', () => {
    expect(stepZoom(1.2, 'in')).toBe(1.25);
    expect(stepZoom(1.2, 'out')).toBe(1.1);
    // As Chromium hands a factor back, a hair off its level.
    expect(stepZoom(1.2500001, 'in')).toBe(1.5);
    expect(stepZoom(7, 'out')).toBe(5);
  });

  it('treats a factor that is not a positive number as 100%', () => {
    expect(stepZoom(Number.NaN, 'in')).toBe(1.1);
    expect(stepZoom(0, 'out')).toBe(0.9);
  });
});

describe('zoomPercent', () => {
  it('shows a factor as a whole percentage', () => {
    expect(zoomPercent(1)).toBe(100);
    expect(zoomPercent(1.25)).toBe(125);
    expect(zoomPercent(0.33)).toBe(33);
    expect(zoomPercent(0.67)).toBe(67);
  });
});

describe('findResultText', () => {
  it('says nothing before a search', () => {
    expect(findResultText('', null)).toBe('');
  });
  it('shows the position among the matches', () => {
    expect(findResultText('a', { active: 2, total: 7 })).toBe('2 of 7');
  });
  it('says so when nothing matched', () => {
    expect(findResultText('a', { active: 0, total: 0 })).toBe('No matches');
  });
  it('shows nothing while the first result is pending', () => {
    expect(findResultText('a', null)).toBe('');
  });
});

describe('suggestFromHistory', () => {
  const history = [
    entry('https://example.com/docs', 'Docs home', 3),
    entry('https://news.test/', 'Daily news', 2),
    entry('https://example.com/blog', 'Blog', 1),
  ];

  it('offers nothing for an empty query', () => {
    expect(suggestFromHistory(history, '  ')).toEqual([]);
  });

  it('matches url or title, ignoring case, keeping newest first', () => {
    expect(suggestFromHistory(history, 'EXAMPLE').map((e) => e.url)).toEqual([
      'https://example.com/docs',
      'https://example.com/blog',
    ]);
    expect(suggestFromHistory(history, 'daily').map((e) => e.url)).toEqual(['https://news.test/']);
  });

  it('sorts by recency even when the list is not', () => {
    const shuffled = [history[2], history[0]];
    expect(suggestFromHistory(shuffled, 'example').map((e) => e.at)).toEqual([3, 1]);
  });

  it('leaves out the entry the bar already shows', () => {
    expect(
      suggestFromHistory(history, 'example', { exclude: 'https://example.com/docs' }).map(
        (e) => e.url,
      ),
    ).toEqual(['https://example.com/blog']);
  });

  it('caps the list', () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(`https://a.test/${i}`, '', i));
    expect(suggestFromHistory(many, 'a.test')).toHaveLength(MAX_SUGGESTIONS);
    expect(MAX_SUGGESTIONS).toBe(8);
  });
});
