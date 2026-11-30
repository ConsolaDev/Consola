/**
 * The files attached to a message (CON-232): what a picked, pasted or dropped file is sent as,
 * whether it may be attached (the wire's rules, `@consola/conversation/attachmentUpload`, said as
 * it is attached, before anything is sent), and the row at the message box's top: an image as a
 * thumbnail that opens the lightbox, any other file as a tile with its name and size, each with a
 * round × that removes it (`attachments/AttachmentStrip.tsx`).
 *
 * A thumbnail is drawn only from a `blob:` URL this view made of the person's own file
 * (`URL.createObjectURL`), checked by `attachmentPreviewAllowed` as a stored attachment's preview
 * is, and released as the attachment goes or the view unmounts. Nothing is drawn from the file's
 * name or type but text.
 */
import {
  attachmentRefusal,
  attachmentSizeText,
  attachmentsRefusal,
  attachmentTypeOf,
} from '@consola/conversation/attachmentUpload';

import { AttachmentStrip } from '../attachments/AttachmentStrip.tsx';
import type { ComposerAttachment } from './draft.ts';
import { newUploadId } from './ids.ts';

/** What a file with no type is sent as. */
const UNKNOWN_TYPE = 'application/octet-stream';

/** The name a pasted file without one is given: `pasted image.png`, `pasted file`. */
function nameOf(file: File, type: 'image' | 'file', mimeType: string): string {
  const name = file.name.trim();
  if (name !== '') return name;
  return type === 'image' ? `pasted image.${mimeType.slice('image/'.length)}` : 'pasted file';
}

/** `file` as the message would carry it: an image of the four raster types, else a file. */
export function composerAttachmentOf(file: File): ComposerAttachment {
  const declared = file.type.trim().toLowerCase();
  const type = attachmentTypeOf(declared);
  const mimeType = declared === '' ? UNKNOWN_TYPE : declared;
  return {
    uploadId: newUploadId(),
    file,
    type,
    name: nameOf(file, type, mimeType),
    mimeType,
    sizeBytes: file.size,
  };
}

/**
 * `files` as attachments to join `current`, and what refused the ones left out: each is checked
 * alone, then with what is already attached (too many, images too large together).
 */
export function attachFiles(current: readonly ComposerAttachment[], files: readonly File[]) {
  const added: ComposerAttachment[] = [];
  let refusal: string | null = null;
  for (const file of files) {
    const attachment = composerAttachmentOf(file);
    const problem =
      attachmentRefusal(attachment) ?? attachmentsRefusal([...current, ...added, attachment]);
    if (problem === undefined) added.push(attachment);
    else refusal ??= problem;
  }
  return { added, refusal };
}

/** The files attached to the message, at the card's top: images as thumbnails, files as tiles. */
export function ComposerAttachments({
  attachments,
  onRemove,
  busy,
}: {
  readonly attachments: readonly ComposerAttachment[];
  readonly onRemove: (attachment: ComposerAttachment) => void;
  /** A message is on its way: nothing is removed from it meanwhile. */
  readonly busy: boolean;
}) {
  return (
    <AttachmentStrip
      attachments={attachments.map((attachment) => ({
        key: attachment.uploadId,
        name: attachment.name,
        sizeText: attachmentSizeText(attachment.sizeBytes),
        image: attachment.type === 'image' ? { file: attachment.file } : undefined,
      }))}
      busy={busy}
      className="cui-composer-attachments"
      onRemove={(key) => {
        const attachment = attachments.find((each) => each.uploadId === key);
        if (attachment !== undefined) onRemove(attachment);
      }}
    />
  );
}
