/**
 * An attached image's bytes, read back from the session's host (`attachments.read`,
 * `@consola/conversation/attachmentRead`), a chunk at a time, for a view that draws the message
 * that carries it.
 */
import type { ChatAttachment, ThreadId } from '@consola/conversation';
import {
  ATTACHMENT_READ_WS_METHODS,
  AttachmentReadError,
} from '@consola/conversation/attachmentRead';
import * as Effect from 'effect/Effect';

import { request } from '../rpc/client.ts';
import { resendAfterSocketLoss } from './commands.ts';

// A chunk is small, so half a minute without an answer is a host that is stuck.
const CHUNK_TIMEOUT = '30 seconds';

const refused = (message: string) => new AttachmentReadError({ reason: 'failed', message });

const isNotOffered = (defect: unknown) =>
  typeof defect === 'object' &&
  defect !== null &&
  '_tag' in defect &&
  defect._tag === 'NotOfferedByHost';

/**
 * `image`'s bytes, whole, as the host stored them for a message `threadId` shows. It fails for an
 * image the host does not have, one that is not the size the message says, and a host that does
 * not offer reads (an older bundle).
 */
export const readAttachmentImage = Effect.fn('EnvironmentCommands.readAttachmentImage')(function* (
  threadId: ThreadId,
  image: Pick<ChatAttachment, 'id' | 'sizeBytes'>,
) {
  const bytes = new Uint8Array(image.sizeBytes);
  let offset = 0;
  while (offset < bytes.length) {
    const chunk = yield* resendAfterSocketLoss(
      request(ATTACHMENT_READ_WS_METHODS.read, { threadId, attachmentId: image.id, offset }).pipe(
        Effect.timeoutOrElse({
          duration: CHUNK_TIMEOUT,
          orElse: () => Effect.fail(refused('The image did not arrive in time.')),
        }),
        Effect.catchDefect((defect) =>
          isNotOffered(defect)
            ? Effect.fail(refused('This conversation does not hand out its images.'))
            : Effect.die(defect),
        ),
      ),
    );
    if (chunk.sizeBytes !== bytes.length || offset + chunk.data.length > bytes.length) {
      return yield* refused('The image is not the size its message says.');
    }
    bytes.set(chunk.data, offset);
    offset += chunk.data.length;
  }
  return bytes;
});
