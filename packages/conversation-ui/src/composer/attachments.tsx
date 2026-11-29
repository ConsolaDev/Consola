/**
 * The files attached to a message (CON-232): what a picked, pasted or dropped file is sent as,
 * whether it may be attached (the wire's rules, `@consola/conversation/attachmentUpload`, said as
 * it is attached, before anything is sent), and the list above the message box, each with its
 * name, its size, a way to remove it and, for an image, a preview.
 *
 * A preview is drawn only from a `blob:` URL this view made of the person's own file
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
import { Button } from '@radix-ui/themes';
import { useEffect, useState } from 'react';

import { attachmentPreviewAllowed } from '../markdown/imagePolicy.ts';
import type { ComposerAttachment } from './draft.ts';
import { newUploadId } from './ids.ts';
import { unavailable } from './unavailable.ts';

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
export function attachFiles(
  current: readonly ComposerAttachment[],
  files: readonly File[],
): { readonly added: ComposerAttachment[]; readonly refusal: string | null } {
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

/** A `blob:` URL of each attached image, made while it is attached and released as it goes. */
function usePreviews(attachments: readonly ComposerAttachment[]): ReadonlyMap<string, string> {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const made = new Map<string, string>();
    for (const attachment of attachments) {
      if (attachment.type === 'image') {
        made.set(attachment.uploadId, URL.createObjectURL(attachment.file));
      }
    }
    setPreviews(made);
    return () => {
      for (const url of made.values()) URL.revokeObjectURL(url);
    };
  }, [attachments]);
  return previews;
}

/** The files attached to the message, above the message box. */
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
  const previews = usePreviews(attachments);
  if (attachments.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="cui-attachments cui-composer-attachments">
      {attachments.map((attachment) => {
        const preview = previews.get(attachment.uploadId);
        return (
          <li className="cui-attachment" key={attachment.uploadId}>
            {preview !== undefined && attachmentPreviewAllowed(preview) ? (
              <img alt="" className="cui-attachment-preview" src={preview} />
            ) : null}
            <span className="cui-attachment-name">{attachment.name}</span>
            <span className="cui-item-detail">{attachmentSizeText(attachment.sizeBytes)}</span>
            <Button
              {...unavailable(busy)}
              aria-label={`Remove ${attachment.name}`}
              color="gray"
              onClick={() => {
                if (!busy) onRemove(attachment);
              }}
              size="1"
              type="button"
              variant="ghost"
            >
              Remove
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
