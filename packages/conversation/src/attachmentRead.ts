/**
 * An attached image, read back from the session's host, Consola's own: a message names its
 * attachments by the ids the host stored them under (`attachmentUpload.ts`), and a client that
 * draws the message has the id alone, whether it sent the message a moment ago or opened the
 * conversation today. So it asks the host for the image's bytes, a chunk at a time, over the
 * conversation's own connection, as an upload goes up. The host answers only an image the thread
 * asked about shows in one of its messages. It does no I/O, and loads anywhere.
 */
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EnvironmentAuthorizationError } from './auth.ts';
import { NonNegativeInt, PositiveInt, ThreadId } from './baseSchemas.ts';
import { ChatAttachmentId, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from './chatAttachment.ts';
import { RpcScopeAuthorization } from './rpc.ts';

export const ATTACHMENT_READ_WS_METHODS = {
  read: 'attachments.read',
} as const;

/** The most one answer carries: 512 KiB, about 700 KB as base64 in its frame. */
export const ATTACHMENT_READ_CHUNK_MAX_BYTES = 512 * 1024;

/** Which image, by the id the thread's message names it under, and from which byte. */
export const AttachmentReadInput = Schema.Struct({
  threadId: ThreadId,
  attachmentId: ChatAttachmentId,
  offset: NonNegativeInt,
});
export type AttachmentReadInput = typeof AttachmentReadInput.Type;

/** The image's bytes from the offset asked for, never none, and how many it has in all. */
export const AttachmentReadChunk = Schema.Struct({
  data: Schema.Uint8ArrayFromBase64.check(
    Schema.makeFilter(
      (bytes: Uint8Array) =>
        (bytes.length > 0 && bytes.length <= ATTACHMENT_READ_CHUNK_MAX_BYTES) ||
        `An answer carries 1 to ${ATTACHMENT_READ_CHUNK_MAX_BYTES} bytes.`,
    ),
  ),
  sizeBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
});
export type AttachmentReadChunk = typeof AttachmentReadChunk.Type;

/**
 * Why a host answered no bytes: the thread shows no such image, or its file is gone or is not what
 * the message says (`not-found`, whichever, so a refusal says nothing of other threads), or a
 * failure of the host's own (`failed`).
 */
export class AttachmentReadError extends Schema.TaggedError<AttachmentReadError>()(
  'AttachmentReadError',
  {
    reason: Schema.Literals(['not-found', 'failed']),
    message: Schema.String,
  },
) {}

export const WsAttachmentsReadRpc = Rpc.make(ATTACHMENT_READ_WS_METHODS.read, {
  payload: AttachmentReadInput,
  success: AttachmentReadChunk,
  error: Schema.Union([AttachmentReadError, EnvironmentAuthorizationError]),
});

/** The read's one method, beside the thread's (`WsThreadRpcGroup`). */
export const AttachmentReadRpcGroup =
  RpcGroup.make(WsAttachmentsReadRpc).middleware(RpcScopeAuthorization);
