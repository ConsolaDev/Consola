import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS, imageSourcePolicy } from './contentSecurity';
import { CONVERSATION_IMAGE_ORIGINS } from './sessionChat';

describe('the page refuses to be framed', () => {
  it('by any page, by both headers a browser may read', () => {
    expect(FRAME_REFUSAL_HEADERS).toEqual({
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    });
  });
});

describe('the page’s image policy', () => {
  it('loads images from the app’s own sources and the chat’s origins alone', () => {
    expect(CONVERSATION_IMAGE_ORIGINS).toEqual([]);
    expect(imageSourcePolicy()).toBe(
      "img-src 'self' data: blob: https://*.googleusercontent.com https://avatars.githubusercontent.com",
    );
  });
});
