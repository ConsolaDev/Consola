/**
 * What the host decides about an attachment's upload (`@consola/conversation/attachmentUpload`,
 * CON-232), with no I/O: whether a chunk is taken, which bytes are written where, whether the
 * bytes of an image are the image they were sent as, and whether a message may name an
 * attachment. `runtime/attachmentUploads.ts` does what these decide, on disk.
 *
 * The bytes are the person's and untrusted. An upload is one file of the size its description
 * gives, written in order, never past its end; an image is stored only when its first bytes are
 * the type it was sent as (no SVG, no HTML under an image's name); and a message names only an
 * attachment this host stored for its thread, as the host stored it.
 */
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from '@consola/conversation';
import type { PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES } from '@consola/conversation';
import {
  ATTACHMENT_MESSAGE_MAX_BYTES,
  messageAttachmentLimitRefusal,
} from '@consola/conversation/attachmentUpload';
import type {
  AttachmentUploadChunk,
  AttachmentUploadProgress,
  AttachmentUploadRefusalReason,
  StoredChatAttachment,
} from '@consola/conversation/attachmentUpload';

/** The most uploads under way at once, in one session's store. */
export const MAX_RECEIVING_UPLOADS = 8;

/**
 * The most bytes a session's store holds of uploads no message has named yet, under way or
 * stored: twice what one message may carry together (`ATTACHMENT_MESSAGE_MAX_BYTES`, 128 MiB), so
 * a whole message fits while no more than one other message's worth is held unsent (a send that
 * failed part-way, whose attachments the person then changed). Past it a new upload is `busy`
 * until one is sent or dropped.
 */
export const UNSENT_UPLOADS_MAX_BYTES = 2 * ATTACHMENT_MESSAGE_MAX_BYTES;

/** An upload that gets no chunk for this long is dropped, and its bytes deleted. */
export const UPLOAD_IDLE_MS = 10 * 60 * 1000;

/**
 * An upload not whole this long after it started is dropped, however its chunks come: half an
 * hour, in which a 50 MiB file needs under 30 KiB a second. A drip of a byte every few minutes
 * would otherwise keep it under way for good, and eight of them would keep the session `busy`.
 */
export const UPLOAD_MAX_MS = 30 * 60 * 1000;

/** A stored attachment that no message names within this long is dropped, and its file deleted. */
export const UNSENT_KEEP_MS = 60 * 60 * 1000;

/** How often a session's store drops what went quiet, besides before every chunk and message. */
export const SWEEP_EVERY_MS = 60 * 1000;

/** What an upload says it is, which every one of its chunks repeats. */
export type UploadFacts = Pick<
  AttachmentUploadChunk,
  'threadId' | 'type' | 'name' | 'mimeType' | 'sizeBytes'
>;

export const factsOf = (chunk: AttachmentUploadChunk): UploadFacts => ({
  threadId: chunk.threadId,
  type: chunk.type,
  name: chunk.name,
  mimeType: chunk.mimeType,
  sizeBytes: chunk.sizeBytes,
});

const sameFacts = (a: UploadFacts, b: UploadFacts) =>
  a.threadId === b.threadId &&
  a.type === b.type &&
  a.name === b.name &&
  a.mimeType === b.mimeType &&
  a.sizeBytes === b.sizeBytes;

/** Where an upload stands: receiving its bytes, or stored as an attachment. */
export type UploadPhase =
  | { readonly phase: 'receiving'; readonly facts: UploadFacts; readonly receivedBytes: number }
  | {
      readonly phase: 'stored';
      readonly facts: UploadFacts;
      readonly attachment: StoredChatAttachment;
    };

export type ChunkDecision =
  | {
      readonly kind: 'refuse';
      readonly reason: AttachmentUploadRefusalReason;
      readonly message: string;
    }
  /** Nothing to write: say how far the upload is. */
  | { readonly kind: 'answer'; readonly progress: AttachmentUploadProgress }
  /** A new upload: open its file, then take the chunk as the upload's first. */
  | { readonly kind: 'open' }
  /** Write the chunk's bytes at `offset`; `completes` when they are the file's last. */
  | { readonly kind: 'write'; readonly offset: number; readonly completes: boolean };

const refuse = (reason: AttachmentUploadRefusalReason, message: string): ChunkDecision => ({
  kind: 'refuse',
  reason,
  message,
});

/**
 * What to do with `chunk`, given its upload (`undefined` for one the host does not know) and
 * what the host holds now. A chunk that is not the next one (a resend after a lost socket, or one
 * past a gap) writes nothing and is answered with how much the host holds, so the client goes on
 * from there.
 */
export function decideChunk(input: {
  readonly upload: UploadPhase | undefined;
  readonly chunk: AttachmentUploadChunk;
  /** Uploads under way now. */
  readonly receiving: number;
  /** Bytes of uploads no message has named yet, under way or stored. */
  readonly unsentBytes: number;
}): ChunkDecision {
  const { upload, chunk } = input;
  if (upload !== undefined && !sameFacts(upload.facts, factsOf(chunk))) {
    return refuse('conflict', 'This upload id already names another file. Attach the file again.');
  }
  if (upload?.phase === 'stored') {
    return { kind: 'answer', progress: { status: 'stored', attachment: upload.attachment } };
  }
  if (upload === undefined) {
    if (input.receiving >= MAX_RECEIVING_UPLOADS) {
      return refuse(
        'busy',
        `The host takes ${MAX_RECEIVING_UPLOADS} uploads at a time. Try again once one has finished.`,
      );
    }
    if (input.unsentBytes + chunk.sizeBytes > UNSENT_UPLOADS_MAX_BYTES) {
      return refuse(
        'busy',
        'The host holds as many attachments not yet sent as it takes. Send them, or try again within the hour.',
      );
    }
    return { kind: 'open' };
  }
  if (chunk.data.length === 0 || chunk.offset !== upload.receivedBytes) {
    return {
      kind: 'answer',
      progress: { status: 'receiving', receivedBytes: upload.receivedBytes },
    };
  }
  const end = chunk.offset + chunk.data.length;
  if (end > chunk.sizeBytes) {
    return refuse('too-large', `This chunk runs past the file's end (${chunk.sizeBytes} bytes).`);
  }
  return { kind: 'write', offset: chunk.offset, completes: end === chunk.sizeBytes };
}

/** How many of a file's first bytes `sniffImageType` reads. */
export const IMAGE_SIGNATURE_BYTES = 12;

const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0) =>
  signature.every((byte, index) => bytes[at + index] === byte);

/**
 * The image type a file's first bytes are (PNG, JPEG, GIF or WebP, the types an image is sent
 * as), or null for anything else: an SVG, HTML or a script sent under an image's name is none.
 */
export function sniffImageType(
  head: Uint8Array,
): (typeof PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES)[number] | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39)) {
    return head[5] === 0x61 ? 'image/gif' : null;
  }
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  return null;
}

/**
 * Whether a whole upload may be stored: an image only when its first bytes are the type it was
 * sent as. A file's bytes are stored as they came (under the type `storedMimeType` gives); the
 * agent is told where, and reads it as a file.
 */
export function decideStore(facts: UploadFacts, head: Uint8Array): ChunkDecision | null {
  if (facts.type !== 'image') return null;
  return sniffImageType(head) === facts.mimeType
    ? null
    : refuse('not-an-image', `"${facts.name}" is not the ${facts.mimeType} image it was sent as.`);
}

/** What a file that says it is an image is stored as (`storedMimeType`). */
export const UNCHECKED_FILE_MIME_TYPE = 'application/octet-stream';

/**
 * The type of content an upload is stored with: an image's as it was sent, since its first bytes
 * are that image (`decideStore`); a file's as it was sent, unless it says it is an image
 * (`image/…`, in any case). A file's bytes are never checked, and a harness that sends any
 * `image/…` attachment to its model as an image (Pi's) would send it so, an SVG included, so such
 * a file is stored as `application/octet-stream`. Its name keeps its extension, and the agent is
 * told where it is, as for any file.
 */
export function storedMimeType(facts: UploadFacts): string {
  if (facts.type === 'image') return facts.mimeType;
  return /^image\//i.test(facts.mimeType) ? UNCHECKED_FILE_MIME_TYPE : facts.mimeType;
}

/** An attachment a message names, as the wire carries it. */
type Named = {
  readonly type: string;
  readonly id: string;
  readonly name?: unknown;
  readonly mimeType?: unknown;
  readonly sizeBytes?: unknown;
};

/**
 * The attachments a message may carry in place of the ones it names, as the host stored them, or
 * why it may not: each must be one this host stored for the message's thread, named with what it
 * stored (its type, name, type of content and size), and named once; and together they must be
 * what one message may carry (`messageAttachmentLimitRefusal`: 100 at most, 80 MiB of images),
 * judged on what the host stored, never on what the message says. A harness reads every image of
 * a message into memory at once, so a client that skipped its own check, or named one stored
 * image a thousand times, or attachments other messages already sent, is refused here. The host's
 * own objects go to the orchestration, so nothing a client added to one (a snapshot's source,
 * say) goes with it.
 */
export function decideNamedAttachments(
  named: readonly Named[],
  storedFor: (id: string) => StoredChatAttachment | undefined,
):
  | { readonly ok: true; readonly attachments: StoredChatAttachment[] }
  | { readonly ok: false; readonly message: string } {
  // Counted before anything is looked up, so a message naming a great many costs nothing.
  if (named.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return {
      ok: false,
      message: `A message carries at most ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments.`,
    };
  }
  const attachments: StoredChatAttachment[] = [];
  const seen = new Set<string>();
  for (const attachment of named) {
    if (seen.has(attachment.id)) {
      return {
        ok: false,
        message: 'This message names the same attachment twice. Attach each file once.',
      };
    }
    seen.add(attachment.id);
    const stored = storedFor(attachment.id);
    if (
      stored === undefined ||
      stored.type !== attachment.type ||
      stored.name !== attachment.name ||
      stored.mimeType !== attachment.mimeType ||
      stored.sizeBytes !== attachment.sizeBytes
    ) {
      return {
        ok: false,
        message:
          'This message names an attachment the host does not hold (it was never uploaded here, or it went unsent for an hour). Attach it again.',
      };
    }
    attachments.push(stored);
  }
  const together = messageAttachmentLimitRefusal(attachments);
  if (together !== undefined) return { ok: false, message: together };
  return { ok: true, attachments };
}
