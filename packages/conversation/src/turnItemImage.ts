/**
 * An image of one of a thread's items, Consola's own: the file a tool opened, or one of the images
 * its result holds, which a view draws under the item's row. A client names the thread, the item
 * and which image, never a path: the host takes the file's path from the item's own record. It
 * answers the bytes a chunk at a time, over the conversation's own connection, as an attachment
 * goes up (`attachmentUpload.ts`). It does no I/O, and loads anywhere.
 */
import * as Schema from 'effect/Schema';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { EnvironmentAuthorizationError } from './auth.ts';
import { NonNegativeInt, PositiveInt, ThreadId, TurnItemId } from './baseSchemas.ts';
import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from './chatAttachment.ts';
import { RpcScopeAuthorization } from './rpc.ts';

export const TURN_ITEM_IMAGE_WS_METHODS = {
  read: 'turnItems.readImage',
} as const;

/**
 * The most one answer carries: 1 MiB, about 1.4 MB as base64 in its frame, far under the 16 MiB a
 * frame may carry (`SOCKET_FRAME_MAX_BYTES`). Most screenshots fit in one.
 */
export const TURN_ITEM_IMAGE_CHUNK_MAX_BYTES = 1024 * 1024;

/**
 * Which image of an item: the file its tool opened, or one of its result's images, by its place
 * among them (harness-core's `toolOutputImages`).
 */
export const TurnItemImage = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('viewed') }),
  Schema.Struct({ kind: Schema.Literal('output'), index: NonNegativeInt }),
]);
export type TurnItemImage = typeof TurnItemImage.Type;

/** Which image, of which item, and from which of its bytes. */
export const TurnItemImageInput = Schema.Struct({
  threadId: ThreadId,
  itemId: TurnItemId,
  image: TurnItemImage,
  offset: NonNegativeInt,
});
export type TurnItemImageInput = typeof TurnItemImageInput.Type;

/** The image's bytes from the offset asked for (never none), its type, and how many it has. */
export const TurnItemImageChunk = Schema.Struct({
  data: Schema.Uint8ArrayFromBase64.check(
    Schema.makeFilter(
      (bytes: Uint8Array) =>
        (bytes.length > 0 && bytes.length <= TURN_ITEM_IMAGE_CHUNK_MAX_BYTES) ||
        `An answer carries 1 to ${TURN_ITEM_IMAGE_CHUNK_MAX_BYTES} bytes.`,
    ),
  ),
  /** What the bytes are, read from the bytes themselves: PNG, JPEG, GIF or WebP, never SVG. */
  mimeType: Schema.Literals(PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES),
  sizeBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
});
export type TurnItemImageChunk = typeof TurnItemImageChunk.Type;

/**
 * Why a host answered no bytes. `not-found` is every reason there is no image to show: no such
 * item, another thread's, a file that is gone or is not an image, one that is too large. They
 * read the same, so a refusal says nothing about other threads or files. `failed` is a failure of
 * the host's own.
 */
export class TurnItemImageError extends Schema.TaggedError<TurnItemImageError>()(
  'TurnItemImageError',
  {
    reason: Schema.Literals(['not-found', 'failed']),
    message: Schema.String,
  },
) {}

export const WsTurnItemsReadImageRpc = Rpc.make(TURN_ITEM_IMAGE_WS_METHODS.read, {
  payload: TurnItemImageInput,
  success: TurnItemImageChunk,
  error: Schema.Union([TurnItemImageError, EnvironmentAuthorizationError]),
});

/** The read's one method, beside the thread's (`WsThreadRpcGroup`). */
export const TurnItemImageRpcGroup =
  RpcGroup.make(WsTurnItemsReadImageRpc).middleware(RpcScopeAuthorization);
