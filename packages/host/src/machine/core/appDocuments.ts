/**
 * Which saved MCP app document an open session may hand desktop main (42.43, CON-211): only one
 * its own thread drew. Every session of the machine host shares the orchestration's attachments
 * folder, so a document is never found by its id alone: the session's thread must hold the tool
 * row that names it (`mcpAppFromToolItem`, as the session host's record finds one), and that
 * row's app says the policy its tool declared, which the document is served with. The id is
 * checked against the thread too (`machine/runtime/appDocuments.ts`, `threadAppOf`), since a
 * tool's output can name any id.
 */
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';

/**
 * The app among the thread's items whose document is saved as `attachmentId`, or undefined when
 * no tool row of the thread names it.
 */
export function savedAppOf(
  turnItems: OrchestrationV2ThreadProjection['turnItems'],
  attachmentId: string,
): McpAppReference | undefined {
  for (const item of turnItems) {
    if (item.type !== 'dynamic_tool') continue;
    const app = mcpAppFromToolItem(item);
    if (app?.attachmentId === attachmentId) return app;
  }
  return undefined;
}

/**
 * A saved document's text: its bytes as UTF-8, a leading byte order mark kept (t3 keeps one, and
 * `mcpAppDocumentResponse` reads past it), or undefined for bytes that are not UTF-8.
 */
export function savedDocumentText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
