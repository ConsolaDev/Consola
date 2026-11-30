import { describe, expect, it } from 'vitest';
import { FAVOURITES_KEPT, favouritesText, readFavouritesText } from './modelFavourites';

describe('the starred models, as this browser keeps them', () => {
  it('read back as they were written', () => {
    const favourites = [
      { driver: 'claudeAgent', model: 'claude-opus-5-5' },
      { driver: 'codex', model: 'gpt-6-astra' },
    ];
    expect(readFavouritesText(favouritesText(favourites))).toEqual(favourites);
  });

  it('read nothing from nothing, or from text that is not a list', () => {
    expect(readFavouritesText(null)).toEqual([]);
    expect(readFavouritesText('{nope')).toEqual([]);
    expect(readFavouritesText('{"driver":"codex","model":"x"}')).toEqual([]);
  });

  it('keep only well-formed entries, each once, and the newest past the cap', () => {
    expect(
      readFavouritesText(
        JSON.stringify([
          { driver: 'claudeAgent', model: 'claude-opus-5-5' },
          { driver: 'claudeAgent', model: 'claude-opus-5-5' },
          { driver: 'codex' },
          { driver: '', model: 'x' },
          { driver: 1, model: 'x' },
          null,
          'claude-opus-5-5',
          { driver: 'codex', model: 'gpt-6-astra', extra: '<b>' },
        ]),
      ),
    ).toEqual([
      { driver: 'claudeAgent', model: 'claude-opus-5-5' },
      { driver: 'codex', model: 'gpt-6-astra' },
    ]);
    const many = Array.from({ length: FAVOURITES_KEPT + 3 }, (_, index) => ({
      driver: 'claudeAgent',
      model: `model-${index}`,
    }));
    const kept = readFavouritesText(favouritesText(many));
    expect(kept).toHaveLength(FAVOURITES_KEPT);
    expect(kept[0]?.model).toBe('model-3');
  });

  it('store only the driver and the slug', () => {
    const extra = { driver: 'codex', model: 'gpt-6-astra', note: 'kept?' };
    expect(favouritesText([extra])).toBe('[{"driver":"codex","model":"gpt-6-astra"}]');
  });
});
