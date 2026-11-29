import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import {
  createAttachmentId,
  createPendingAttachmentId,
} from '@consola/orchestration/attachmentStore.ts';
import { describe, expect, it } from 'vite-plus/test';
import { isThreadDocumentId, threadAppOf } from './appDocuments.ts';

type Projection = Pick<OrchestrationV2ThreadProjection, 'thread' | 'turnItems'>;

const THREAD = 'session-sprocket';
const OTHER_THREAD = 'session-catalog-portal';

const made = (id: string | null): string => {
  if (id === null) throw new Error('no attachment id');
  return id;
};

/** A document as `McpAppSnapshot` saves one for a thread: `<thread>-<uuid>-html`. */
const savedDocument = (threadId: string) => made(createAttachmentId(threadId, 'html'));

/** A tool row naming an app's document, as any tool's output could. */
const appRow = (attachmentId: string) => ({
  type: 'dynamic_tool',
  toolName: 'mcp__sprocket__show_dashboard',
  output: {
    t3McpApp: {
      attachmentId,
      server: 'sprocket',
      tool: 'show_dashboard',
      resourceUri: 'ui://sprocket/dashboard',
      csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
    },
    result: { content: [{ type: 'text', text: 'The dashboard' }] },
  },
});

/** The session's thread, whose tool rows name `attachmentIds`. */
const threadNaming = (...attachmentIds: readonly string[]) =>
  ({
    thread: { id: THREAD },
    turnItems: attachmentIds.map(appRow),
  }) as unknown as Projection;

describe('the saved app document a thread hands main', () => {
  it('is one a tool row of the thread names, saved for that thread', () => {
    const own = savedDocument(THREAD);
    expect(threadAppOf(threadNaming(own), own)).toMatchObject({
      attachmentId: own,
      csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
    });
  });

  it("is none for another thread's document, though a row of this thread names it", () => {
    const theirs = savedDocument(OTHER_THREAD);
    expect(threadAppOf(threadNaming(theirs), theirs)).toBeUndefined();
  });

  it('is none for an upload or an image of the thread, though a row names it', () => {
    for (const notADocument of [
      made(createAttachmentId(THREAD)), // an upload, as the host stores one
      made(createAttachmentId(THREAD, '.png')),
      made(createAttachmentId(THREAD, '.bin')),
      createPendingAttachmentId('html'),
    ]) {
      expect(threadAppOf(threadNaming(notADocument), notADocument)).toBeUndefined();
    }
  });

  it('is none for a document of the thread no row names', () => {
    expect(threadAppOf(threadNaming(), savedDocument(THREAD))).toBeUndefined();
  });

  it('reads the thread part as the attachment store makes it', () => {
    expect(isThreadDocumentId(THREAD, savedDocument(THREAD))).toBe(true);
    expect(isThreadDocumentId('Session Sprocket', savedDocument(THREAD))).toBe(true);
    expect(isThreadDocumentId(THREAD, savedDocument(`${THREAD}-2`))).toBe(false);
    expect(isThreadDocumentId(THREAD, `${savedDocument(THREAD)}.html`)).toBe(false);
    expect(isThreadDocumentId(THREAD, '../session-sprocket')).toBe(false);
    expect(isThreadDocumentId('', savedDocument(THREAD))).toBe(false);
  });
});
