import { ThreadId, TurnItemId } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vite-plus/test';
import { outputImageDataOf, readsInside, viewedImagePathOf } from './turnItemImage.ts';

type Tool = Extract<OrchestrationV2TurnItem, { type: 'dynamic_tool' }>;

const tool = (extra: Partial<Tool>): OrchestrationV2TurnItem => ({
  type: 'dynamic_tool',
  id: TurnItemId.make('item-sprocket'),
  threadId: ThreadId.make('thread-sprocket'),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: 'completed',
  title: 'Read diagram.png',
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe('2026-12-03T00:00:00Z'),
  toolName: 'Read',
  input: {},
  ...extra,
});

describe('the image a tool opened', () => {
  it('is at the path of a tool call that finished', () => {
    expect(viewedImagePathOf(tool({ viewedImagePath: '/srv/catalog-portal/a.png' }))).toBe(
      '/srv/catalog-portal/a.png',
    );
    expect(viewedImagePathOf(tool({}))).toBeNull();
  });

  it('is none for a call that did not finish: the person refused it, say', () => {
    for (const status of ['pending', 'running', 'waiting', 'failed', 'interrupted', 'cancelled']) {
      expect(
        viewedImagePathOf(
          tool({ viewedImagePath: '/srv/catalog-portal/a.png', status: status as Tool['status'] }),
        ),
      ).toBeNull();
    }
  });

  it('is none for a path no file has, and for any other kind of item', () => {
    expect(viewedImagePathOf(tool({ viewedImagePath: 'a\0.png' }))).toBeNull();
    expect(viewedImagePathOf(tool({ viewedImagePath: 'a'.repeat(4097) }))).toBeNull();
    // A command that carries a path or an image it should not.
    const command = {
      ...tool({ viewedImagePath: '/a.png' }),
      type: 'command_execution',
      input: 'open a.png',
      output: [{ type: 'image', mimeType: 'image/png', data: 'Zmlyc3Q=' }],
    } as unknown as OrchestrationV2TurnItem;
    expect(viewedImagePathOf(command)).toBeNull();
    expect(outputImageDataOf(command, 0)).toBeNull();
  });
});

describe('an image of a result', () => {
  const output = [
    { type: 'text', text: 'Two screenshots' },
    { type: 'image', mimeType: 'image/png', data: 'Zmlyc3Q=' },
    { type: 'image', mimeType: 'image/svg+xml', data: 'PHN2Zy8+' },
    { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'c2Vjb25k' } },
  ];

  it('is one of the raster images it holds, by its place among them', () => {
    expect(outputImageDataOf(tool({ output }), 0)).toBe('Zmlyc3Q=');
    expect(outputImageDataOf(tool({ output }), 1)).toBe('c2Vjb25k');
    expect(outputImageDataOf(tool({ output }), 2)).toBeNull();
    expect(outputImageDataOf(tool({}), 0)).toBeNull();
    expect(outputImageDataOf(tool({ output: 'a text' }), 0)).toBeNull();
  });

  it('is none without its data, or past the size limit', () => {
    expect(
      outputImageDataOf(tool({ output: [{ type: 'image', mimeType: 'image/png' }] }), 0),
    ).toBeNull();
    const data = 'A'.repeat(15 * 1024 * 1024);
    expect(
      outputImageDataOf(tool({ output: [{ type: 'image', mimeType: 'image/png', data }] }), 0),
    ).toBeNull();
  });
});

it('reads inside an image that has bytes and is small enough', () => {
  expect(readsInside(1, 0)).toBe(true);
  expect(readsInside(10 * 1024 * 1024, 10 * 1024 * 1024 - 1)).toBe(true);
  expect(readsInside(0, 0)).toBe(false);
  expect(readsInside(10 * 1024 * 1024 + 1, 0)).toBe(false);
  expect(readsInside(4, 4)).toBe(false);
});
