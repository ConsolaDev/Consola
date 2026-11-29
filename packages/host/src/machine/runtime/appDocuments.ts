/**
 * Which saved MCP app document of an open session's thread the machine host hands desktop main
 * (42.43, CON-211), by its id as well as by its row. A tool row naming the document is not enough
 * on its own: what a tool's output says is the tool's to write (a Codex MCP tool's is not checked
 * for a forged app, as Claude's is), and every session shares one attachments folder, so a row
 * could name another thread's document, an image or an upload. So the id must also be one the
 * orchestration made for an app document of this thread: its thread part the thread's
 * (`parseThreadSegmentFromAttachmentId`, as `threadHtmlRenderAttachmentIds` checks one), and its
 * kind a saved document (`McpAppSnapshot`'s `-html`, saved as `<id>.html`), never an image or an
 * upload, whose ids carry no such suffix.
 */
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import {
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from '@consola/orchestration/attachmentStore.ts';
import { savedAppOf } from '../core/appDocuments.ts';

/** The kind `McpAppSnapshot` gives every app document it saves: an id ending `-html`. */
const SAVED_DOCUMENT_KIND = 'html';

/** Whether `attachmentId` is a document the orchestration saved for `threadId`'s thread. */
export function isThreadDocumentId(threadId: string, attachmentId: string): boolean {
  const segment = toSafeThreadAttachmentSegment(threadId);
  return (
    segment !== null &&
    parseThreadSegmentFromAttachmentId(attachmentId) === segment &&
    parseAttachmentFileExtension(attachmentId) === SAVED_DOCUMENT_KIND
  );
}

/**
 * The app whose document is saved as `attachmentId`, when the id is a saved document of the
 * projection's own thread and a tool row of that thread names it; undefined otherwise.
 */
export function threadAppOf(
  projection: Pick<OrchestrationV2ThreadProjection, 'thread' | 'turnItems'>,
  attachmentId: string,
): McpAppReference | undefined {
  if (!isThreadDocumentId(projection.thread.id, attachmentId)) return undefined;
  return savedAppOf(projection.turnItems, attachmentId);
}
