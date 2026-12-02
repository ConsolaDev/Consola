import { describe, expect, it } from 'vitest';
import { fixedPieces, hasPlaceholder, placeholdersIn, withDefaults } from './placeholders';

describe('placeholders', () => {
  it('are named in order, each once', () => {
    expect(placeholdersIn('https://api.${REGION}.example/${TEAM}/${REGION}')).toEqual([
      'REGION',
      'TEAM',
    ]);
    expect(placeholdersIn('${REGION:-eu}')).toEqual(['REGION']);
    expect(placeholdersIn('https://api.example')).toEqual([]);
  });

  it('are seen half-written too', () => {
    expect(hasPlaceholder('https://api.${REGION}')).toBe(true);
    expect(hasPlaceholder('https://api.${REG')).toBe(true);
    expect(hasPlaceholder('https://api.example/$5')).toBe(false);
  });

  it('are filled in with their defaults, and left when they have none', () => {
    expect(withDefaults('https://api.${REGION:-eu}.example/${TEAM}')).toBe(
      'https://api.eu.example/${TEAM}',
    );
    expect(withDefaults('${URL:-https://mcp.sprocket.example/mcp}')).toBe(
      'https://mcp.sprocket.example/mcp',
    );
    expect(withDefaults('a${X:-}b')).toBe('ab');
  });

  it('leave the pieces between them', () => {
    expect(fixedPieces('https://api.${A}/x/${B}')).toEqual(['https://api.', '/x/', '']);
    expect(fixedPieces('https://api.example')).toEqual(['https://api.example']);
  });
});
