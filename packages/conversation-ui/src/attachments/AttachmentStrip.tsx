/**
 * A row of attachments, as t3's chat draws them: an image is a small square thumbnail with no
 * text, which dims on hover or focus and shows a magnifier, and opens the lightbox over the row's
 * images when pressed; any other file (or an image with no preview to draw) is a tile as tall,
 * with a file's mark, its name and its size. An image still loading is an empty square as large as
 * its thumbnail, so nothing moves as it comes. Where the row can lose one (the composer's draft),
 * each has a round × on its top right corner.
 *
 * No name is drawn on a thumbnail, so its buttons carry it: "Preview <name>", "Remove <name>", and
 * the image's own alt text. Every image is drawn through `AttachmentImage`, so only from the
 * person's own file, an image the app loaded or a preview `attachmentPreviewAllowed` lets through.
 */
import { useRef, useState } from 'react';

import { unavailable } from '../composer/unavailable.ts';
import { AttachmentImage, attachmentImageDrawn } from './AttachmentImage.tsx';
import type { AttachmentImageSource } from './AttachmentImage.tsx';
import { CrossIcon, FileIcon, ZoomInIcon } from './icons.tsx';
import { AttachmentLightbox } from './Lightbox.tsx';
import type { LightboxImage } from './Lightbox.tsx';

/** One attachment of the row. */
export interface StripAttachment {
  readonly key: string;
  readonly name: string;
  /** Its size in words ("20 KiB"), when known. */
  readonly sizeText: string | null;
  /** Its image, when it has one to draw: a thumbnail; else a tile with its name. */
  readonly image?: AttachmentImageSource | undefined;
  /** Its image is on its way: an empty thumbnail holds its place. */
  readonly loading?: boolean | undefined;
}

export function AttachmentStrip({
  attachments,
  className,
  onRemove,
  busy = false,
}: {
  readonly attachments: readonly StripAttachment[];
  readonly className?: string | undefined;
  /** Takes one out of the row (the composer's draft). Without it, nothing has a ×. */
  readonly onRemove?: ((key: string) => void) | undefined;
  /** Nothing is removed meanwhile (a message is on its way). */
  readonly busy?: boolean | undefined;
}) {
  const [shown, setShown] = useState<number | null>(null);
  const previews = useRef(new Map<string, HTMLButtonElement>());
  const images: LightboxImage[] = [];
  for (const attachment of attachments) {
    if (attachment.image !== undefined && attachmentImageDrawn(attachment.image)) {
      images.push({ key: attachment.key, name: attachment.name, source: attachment.image });
    }
  }
  if (attachments.length === 0) return null;
  const showing = shown !== null && shown < images.length ? shown : null;

  const removeButton = (attachment: StripAttachment) =>
    onRemove === undefined ? null : (
      <button
        {...unavailable(busy)}
        aria-label={`Remove ${attachment.name}`}
        className="cui-attachment-remove"
        onClick={() => {
          if (!busy) onRemove(attachment.key);
        }}
        type="button"
      >
        <CrossIcon size={12} />
      </button>
    );

  return (
    <>
      <ul aria-label="Attachments" className={`cui-attachments ${className ?? ''}`.trim()}>
        {attachments.map((attachment) => {
          const imageIndex = images.findIndex((image) => image.key === attachment.key);
          const image = images[imageIndex];
          if (image !== undefined) {
            return (
              <li className="cui-attachment" data-attachment="image" key={attachment.key}>
                <button
                  aria-label={`Preview ${attachment.name}`}
                  className="cui-attachment-thumbnail"
                  onClick={() => setShown(imageIndex)}
                  ref={(node) => {
                    if (node === null) return;
                    previews.current.set(attachment.key, node);
                    return () => {
                      previews.current.delete(attachment.key);
                    };
                  }}
                  type="button"
                >
                  <AttachmentImage
                    alt={attachment.name}
                    className="cui-attachment-preview"
                    source={image.source}
                  />
                  <span aria-hidden="true" className="cui-attachment-zoom">
                    <ZoomInIcon />
                  </span>
                </button>
                {removeButton(attachment)}
              </li>
            );
          }
          if (attachment.loading === true) {
            return (
              <li className="cui-attachment" data-attachment="image" key={attachment.key}>
                <span
                  aria-busy="true"
                  aria-label={attachment.name}
                  className="cui-attachment-loading"
                  role="img"
                />
                {removeButton(attachment)}
              </li>
            );
          }
          return (
            <li className="cui-attachment" data-attachment="file" key={attachment.key}>
              <span className="cui-attachment-file">
                <span aria-hidden="true" className="cui-attachment-file-mark">
                  <FileIcon />
                </span>
                <span className="cui-attachment-text">
                  <span className="cui-attachment-name">{attachment.name}</span>
                  {attachment.sizeText === null ? null : (
                    <span className="cui-attachment-size">{attachment.sizeText}</span>
                  )}
                </span>
              </span>
              {removeButton(attachment)}
            </li>
          );
        })}
      </ul>
      {showing === null ? null : (
        <AttachmentLightbox
          images={images}
          index={showing}
          onClose={() => setShown(null)}
          onIndexChange={setShown}
          returnFocus={(index) => {
            const key = images[index]?.key;
            if (key !== undefined) previews.current.get(key)?.focus();
          }}
        />
      )}
    </>
  );
}
