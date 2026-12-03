import type { ChatAttachment, OrchestrationV2ThreadProjection } from '@consola/conversation';
import { ThreadId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';
import { sentImageOf } from './attachmentRead.ts';

const THREAD = ThreadId.make('sprocket-session');
const UUID = '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';

const image = (fields: Record<string, unknown> = {}) =>
  ({
    type: 'image',
    id: `${THREAD}-${UUID}`,
    name: 'catalog-portal.png',
    mimeType: 'image/png',
    sizeBytes: 1000,
    ...fields,
  }) as ChatAttachment;

/** A thread that shows one item carrying `attachments`. */
const showing = (attachments: readonly ChatAttachment[], type = 'user_message') =>
  [
    { item: { type, attachments } },
  ] as unknown as OrchestrationV2ThreadProjection['visibleTurnItems'];

describe('the image a thread shows in one of its messages', () => {
  it('is found by the id the message names', () => {
    expect(sentImageOf(showing([image()]), image().id)).toEqual(image());
  });

  it('is found in an answer too, which the view draws the same way', () => {
    expect(sentImageOf(showing([image()], 'assistant_message'), image().id)).toEqual(image());
  });

  it('is none for an id no message names, or one another kind of item names', () => {
    expect(sentImageOf(showing([image()]), `${THREAD}-elsewhere`)).toBeUndefined();
    expect(sentImageOf(showing([image()], 'dynamic_tool'), image().id)).toBeUndefined();
    expect(sentImageOf([], image().id)).toBeUndefined();
  });

  it('is never a file, nor an image of a type that is not a plain picture', () => {
    expect(sentImageOf(showing([image({ type: 'file' })]), image().id)).toBeUndefined();
    expect(
      sentImageOf(showing([image({ mimeType: 'image/svg+xml' })]), image().id),
    ).toBeUndefined();
  });
});
