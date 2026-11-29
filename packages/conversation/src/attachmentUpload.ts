/**
 * An attachment's upload, Consola's own (CON-232): the file goes up to the session's host first,
 * in chunks over the conversation's own connection, and the message then names what the host
 * stored (`ChatAttachment`, by its id). The bytes never travel in the message's frame: a message
 * with several 10 MiB images would pass the 16 MiB a frame may carry (`SOCKET_FRAME_MAX_BYTES`,
 * the session gateway's cap), and the socket would close. Each chunk is a request of its own, far
 * under that cap, so an upload goes wherever the conversation does: through the session gateway
 * with the session's pass, and over the port the desktop relays to its machine host.
 *
 * t3 uploads a file over HTTP to a signed URL (`contracts`' `attachments.createUploadUrl`) and an
 * image as a `data:` URL inside one request (`assets.persistChatAttachments`); a session's host
 * serves neither, since a port relayed to the machine host carries no HTTP and one request would
 * hold every image of a message.
 *
 * The client names the upload (`uploadId`, a UUID it makes, as it names a command), sends the
 * upload's description with every chunk, and resends a chunk by the same id after a lost socket:
 * the host answers how much it holds (`receiving`), and once it holds the whole file, the
 * attachment it stored (`stored`), which it answers again for the same id, so a message sent
 * again uploads nothing twice. It does no I/O, and loads anywhere.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { NonNegativeInt, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ChatFileAttachment,
  ChatImageAttachment,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "./chatAttachment.ts";
import { RpcScopeAuthorization } from "./rpc.ts";

export const ATTACHMENT_UPLOAD_WS_METHODS = {
  upload: "attachments.upload",
} as const;

/** The most one chunk carries: 512 KiB, about 700 KB as base64 in its frame. */
export const ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES = 512 * 1024;

/** A version 4 UUID in lowercase, which the client makes: never a path, never a host's id. */
export const AttachmentUploadId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
);
export type AttachmentUploadId = typeof AttachmentUploadId.Type;

/**
 * No control character (a line break, a tab, a NUL), no line or paragraph separator (U+2028,
 * U+2029) and no invisible formatting character (`\p{Cf}`: a right-to-left override such as
 * U+202E, a zero-width space): a name is shown, and named in the agent's prompt, so it stays on
 * one line and reads as it is (`evil\u202Egnp.exe` would show as `evilexe.png`).
 */
const PLAIN_ONE_LINE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

/** A file's name as the person's computer gave it, at most 255 characters on one plain line. */
export const AttachmentUploadName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.isPattern(PLAIN_ONE_LINE),
);

const ChunkBytes = Schema.Uint8ArrayFromBase64.check(
  Schema.makeFilter(
    (bytes: Uint8Array) =>
      bytes.length <= ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES ||
      `A chunk carries at most ${ATTACHMENT_UPLOAD_CHUNK_MAX_BYTES} bytes.`,
  ),
);

const describedBy = {
  threadId: ThreadId,
  uploadId: AttachmentUploadId,
  name: AttachmentUploadName,
  /** Where `data` starts in the file. A chunk with no `data` asks how much the host holds. */
  offset: NonNegativeInt,
  data: ChunkBytes,
} as const;

/** One of the image types every provider reads natively, at most 10 MiB. No SVG. */
export const AttachmentUploadImageChunk = Schema.Struct({
  ...describedBy,
  type: Schema.Literal("image"),
  mimeType: Schema.Literals(PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES),
  sizeBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
});

/** Any other file, at most 50 MiB: the agent is told where the host saved it. */
export const AttachmentUploadFileChunk = Schema.Struct({
  ...describedBy,
  type: Schema.Literal("file"),
  mimeType: TrimmedNonEmptyString.check(
    Schema.isMaxLength(100),
    Schema.isPattern(PLAIN_ONE_LINE),
  ),
  sizeBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
});

/** A chunk of an upload, with the upload's description, which every chunk repeats. */
export const AttachmentUploadChunk = Schema.Union([
  AttachmentUploadImageChunk,
  AttachmentUploadFileChunk,
]);
export type AttachmentUploadChunk = typeof AttachmentUploadChunk.Type;

/** What a host stores from an upload: an image or a file, never an attachment of another kind. */
export const StoredChatAttachment = Schema.Union([ChatImageAttachment, ChatFileAttachment]);
export type StoredChatAttachment = typeof StoredChatAttachment.Type;

/** How far the upload is: the bytes the host holds, or the attachment it stored once it held all. */
export const AttachmentUploadProgress = Schema.Union([
  Schema.Struct({ status: Schema.Literal("receiving"), receivedBytes: NonNegativeInt }),
  Schema.Struct({ status: Schema.Literal("stored"), attachment: StoredChatAttachment }),
]);
export type AttachmentUploadProgress = typeof AttachmentUploadProgress.Type;

/**
 * Why a host refused an upload: a chunk past the file's end or the chunk's cap (`too-large`),
 * bytes that are not the image type they were sent as (`not-an-image`), another thread's upload
 * (`not-this-thread`), an id already used for another file (`conflict`), more uploads under way
 * than the host takes at once (`busy`), or a failure of the host's own (`failed`).
 */
export const AttachmentUploadRefusalReason = Schema.Literals([
  "too-large",
  "not-an-image",
  "not-this-thread",
  "conflict",
  "busy",
  "failed",
]);
export type AttachmentUploadRefusalReason = typeof AttachmentUploadRefusalReason.Type;

export class AttachmentUploadError extends Schema.TaggedError<AttachmentUploadError>()(
  "AttachmentUploadError",
  {
    reason: AttachmentUploadRefusalReason,
    message: Schema.String,
  },
) {}

export const WsAttachmentsUploadRpc = Rpc.make(ATTACHMENT_UPLOAD_WS_METHODS.upload, {
  payload: AttachmentUploadChunk,
  success: AttachmentUploadProgress,
  error: Schema.Union([AttachmentUploadError, EnvironmentAuthorizationError]),
});

/** The upload's one method, beside the thread's (`WsThreadRpcGroup`). */
export const AttachmentUploadRpcGroup = RpcGroup.make(WsAttachmentsUploadRpc).middleware(
  RpcScopeAuthorization,
);

/** What an attachment is said to be before its bytes go anywhere. */
export interface AttachmentFacts {
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/**
 * How a file the person picked is sent: as an image when it is one of the types every provider
 * reads natively (`PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES`), else as a file.
 */
export function attachmentTypeOf(mimeType: string): "image" | "file" {
  return isProviderSendTurnSupportedImageMimeType(mimeType) ? "image" : "file";
}

const MIB = 1024 * 1024;

/** A size as a person reads it: `12.4 MiB`, `300 KiB`, `12 bytes`. */
export function attachmentSizeText(bytes: number): string {
  if (bytes >= MIB) return `${(Math.round((bytes / MIB) * 10) / 10).toString()} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024).toString()} KiB`;
  return `${bytes.toString()} ${bytes === 1 ? "byte" : "bytes"}`;
}

/**
 * Why `attachment` cannot be attached, said before any of it is sent, or undefined: an empty
 * file, an image over 10 MiB, a file over 50 MiB, or a name or type the upload cannot carry.
 */
export function attachmentRefusal(attachment: AttachmentFacts): string | undefined {
  const name = `"${attachment.name}"`;
  if (!Schema.is(AttachmentUploadName)(attachment.name)) {
    return `${name} cannot be attached: its name is empty, longer than 255 characters, or holds a line break or an invisible character.`;
  }
  if (attachment.sizeBytes < 1) return `${name} is empty, so there is nothing to attach.`;
  if (attachment.type === "image") {
    if (!isProviderSendTurnSupportedImageMimeType(attachment.mimeType)) {
      return `${name} cannot be attached as an image: only PNG, JPEG, GIF and WebP images can.`;
    }
    if (attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      return `${name} is too large to attach: it is ${attachmentSizeText(attachment.sizeBytes)}, and an image can be at most ${attachmentSizeText(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)}.`;
    }
    return undefined;
  }
  if (attachment.mimeType.length > 100 || !PLAIN_ONE_LINE.test(attachment.mimeType)) {
    return `${name} cannot be attached: its type cannot be read.`;
  }
  if (attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
    return `${name} is too large to attach: it is ${attachmentSizeText(attachment.sizeBytes)}, and a file can be at most ${attachmentSizeText(PROVIDER_SEND_TURN_MAX_FILE_BYTES)}.`;
  }
  return undefined;
}

/**
 * The most a message's attachments (or one answer's) carry together, images and files: 128 MiB.
 * Over the 80 MiB of images and the 50 MiB of one file, so neither alone is cut, and a host holds
 * at least twice this of uploads no message has named yet, so a whole message fits beside the
 * uploads of one more left unsent (a send that failed part-way). Without it six 50 MiB files would
 * pass every other rule, and a host would refuse the sixth only once five were held.
 */
export const ATTACHMENT_MESSAGE_MAX_BYTES = 128 * 1024 * 1024;

/** What a message's attachments are said to be, for the rules on them together. */
export type MessageAttachmentFacts = Pick<AttachmentFacts, "type" | "mimeType" | "sizeBytes">;

/**
 * Why `attachments` cannot go together with one message (or one answer to a question), or
 * undefined: more than 100 of them, images over 80 MiB together
 * (`getProviderAttachmentLimitError`, the wire's own rule for a message), or all of them over
 * `ATTACHMENT_MESSAGE_MAX_BYTES`. The client asks it
 * before it reads a byte (`attachmentsRefusal`), and the host asks it again of what a message
 * names, as it stored them: a harness reads every image of a message into memory at once.
 */
export function messageAttachmentLimitRefusal(
  attachments: ReadonlyArray<MessageAttachmentFacts>,
): string | undefined {
  if (attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return getProviderAttachmentLimitError(attachments);
  }
  const images = getProviderAttachmentLimitError(attachments);
  if (images !== undefined) return `These attachments are too large to send together. ${images}`;
  const total = attachments.reduce((sum, attachment) => sum + attachment.sizeBytes, 0);
  if (total > ATTACHMENT_MESSAGE_MAX_BYTES) {
    return `These attachments are too large to send together: they are ${attachmentSizeText(total)}, and a message can carry at most ${attachmentSizeText(ATTACHMENT_MESSAGE_MAX_BYTES)}.`;
  }
  return undefined;
}

/**
 * Why `attachments` cannot go with one message, or undefined: the first attachment that cannot
 * be attached (`attachmentRefusal`), then what may not go together
 * (`messageAttachmentLimitRefusal`).
 */
export function attachmentsRefusal(attachments: ReadonlyArray<AttachmentFacts>): string | undefined {
  for (const attachment of attachments) {
    const refusal = attachmentRefusal(attachment);
    if (refusal !== undefined) return refusal;
  }
  return messageAttachmentLimitRefusal(attachments);
}
