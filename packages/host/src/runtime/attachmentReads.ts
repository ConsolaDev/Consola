// @effect-diagnostics nodeBuiltinImport:off - The host reads images from its attachments folder.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { ChatImageAttachment } from '@consola/conversation';
import { ATTACHMENT_READ_CHUNK_MAX_BYTES } from '@consola/conversation/attachmentRead';
import type { AttachmentReadChunk } from '@consola/conversation/attachmentRead';
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from '@consola/orchestration/attachmentStore.ts';

/**
 * Whether `attachmentId` is one the host made for `threadId`'s thread. On the machine host every
 * session shares one attachments folder, so a message naming an id is not enough on its own.
 */
export function isThreadAttachmentId(threadId: string, attachmentId: string): boolean {
  const segment = toSafeThreadAttachmentSegment(threadId);
  return segment !== null && parseThreadSegmentFromAttachmentId(attachmentId) === segment;
}

/**
 * `image`'s bytes from `offset`, at most a chunk of them, or null: nothing stored under its id, a
 * link (never followed, `O_NOFOLLOW`) or anything else that is not a regular file, one of another
 * size than the message says, or an offset past its end.
 */
export async function readStoredImage(
  attachmentsDir: string,
  image: ChatImageAttachment,
  offset: number,
): Promise<AttachmentReadChunk | null> {
  const path = resolveAttachmentPath({ attachmentsDir, attachment: image });
  if (path === null || offset >= image.sizeBytes) return null;
  // Opened without waiting (`O_NONBLOCK`): a FIFO there would otherwise wait for a writer.
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null);
  if (file === null) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== image.sizeBytes) return null;
    const data = new Uint8Array(
      Math.min(ATTACHMENT_READ_CHUNK_MAX_BYTES, image.sizeBytes - offset),
    );
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, offset + length);
      if (bytesRead === 0) return null;
      length += bytesRead;
    }
    return { data, sizeBytes: image.sizeBytes };
  } finally {
    await file.close();
  }
}
