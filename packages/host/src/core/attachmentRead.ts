/**
 * Which attached image a client may read back (`@consola/conversation/attachmentRead`), with no
 * I/O: one a message the thread shows carries, as the thread names it. A file is never one (the
 * view draws it by its name), nor an image of a type that is not a plain picture (an SVG).
 */
import {
  ChatImageAttachment,
  isProviderSendTurnSupportedImageMimeType,
} from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as Schema from 'effect/Schema';

const isImage = Schema.is(ChatImageAttachment);

/** The image among the messages a thread shows whose id is `attachmentId`, or undefined. */
export function sentImageOf(
  shown: OrchestrationV2ThreadProjection['visibleTurnItems'],
  attachmentId: string,
): ChatImageAttachment | undefined {
  for (const { item } of shown) {
    if (item.type !== 'user_message' && item.type !== 'assistant_message') continue;
    for (const attachment of item.attachments ?? []) {
      if (
        attachment.id === attachmentId &&
        isImage(attachment) &&
        isProviderSendTurnSupportedImageMimeType(attachment.mimeType)
      ) {
        return attachment;
      }
    }
  }
  return undefined;
}
