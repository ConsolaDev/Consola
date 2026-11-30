/**
 * The lightbox: the images of one message, or of the composer's draft, one at a time over the
 * whole window, fitted to it on a near-black scrim, as t3's chat shows them. A round Close at the
 * top right, ‹ and › at the edges when there are several, and a caption under the image naming it
 * and its place ("failing-run.png (1/2)"). Escape, Close or a press on the scrim closes it; ← and →
 * move between the images. Each image is drawn as its thumbnail is (`AttachmentImage`), only
 * through `attachmentPreviewAllowed`.
 *
 * It is Radix Themes' `Dialog`, so it holds the keyboard while it is open (Close takes it first),
 * the page behind is hidden from a screen reader, and the keys it answers go no further: an app's
 * own Escape or arrows do not fire too. As it closes, the keyboard goes back to the thumbnail of
 * the image it showed last (`returnFocus`). Radix draws a dialog in a portal at the page's root,
 * with no layer of its own, so this one is drawn inside a layer the view puts there
 * (`.cui-overlay-layer`), whose `z-index` the app sets with `--cui-overlay-layer` to the layer of
 * its own dialogs (the desktop's sits above its in-app browser's pages).
 */
import { Dialog, Portal } from '@radix-ui/themes';
import { useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';

import { AttachmentImage } from './AttachmentImage.tsx';
import type { AttachmentImageSource } from './AttachmentImage.tsx';
import { ChevronLeftIcon, ChevronRightIcon, CrossIcon } from './icons.tsx';

/** One image the lightbox can show. */
export interface LightboxImage {
  readonly key: string;
  readonly name: string;
  readonly source: AttachmentImageSource;
}

/** What the lightbox's dialog is called, for a screen reader. */
export const LIGHTBOX_TITLE = 'Image preview';

/** The caption under an image: its name, and its place when there are several. */
export const lightboxCaption = (name: string, index: number, count: number): string =>
  count > 1 ? `${name} (${index + 1}/${count})` : name;

export function AttachmentLightbox({
  images,
  index,
  onIndexChange,
  onClose,
  returnFocus,
}: {
  readonly images: readonly LightboxImage[];
  /** The image shown, an index into `images`. */
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** Gives the keyboard back as the lightbox closes, to the thumbnail of the image at `index`. */
  readonly returnFocus: (index: number) => void;
}) {
  // The layer the dialog is drawn in, at the page's root: set once the portal has mounted it.
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const count = images.length;
  const image = images[index];

  const move = (step: number) => onIndexChange((index + step + count) % count);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    event.stopPropagation();
    move(event.key === 'ArrowLeft' ? -1 : 1);
  };

  // A press on the scrim around the image closes it; one on the image or its caption does not.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget || event.target === stage.current) onClose();
  };

  return (
    <>
      <Portal asChild>
        <div className="consola-conversation cui-overlay-layer" ref={setLayer} />
      </Portal>
      {layer === null || image === undefined ? null : (
        <Dialog.Root
          onOpenChange={(stays) => {
            if (!stays) onClose();
          }}
          open
        >
          <Dialog.Content
            aria-describedby={undefined}
            className="cui-lightbox"
            container={layer}
            onClick={onClick}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              returnFocus(index);
            }}
            onEscapeKeyDown={(event) => event.stopPropagation()}
            onKeyDown={onKeyDown}
          >
            <Dialog.Title className="cui-visually-hidden">{LIGHTBOX_TITLE}</Dialog.Title>
            <Dialog.Close>
              <button aria-label="Close image preview" className="cui-lightbox-close" type="button">
                <CrossIcon size={18} />
              </button>
            </Dialog.Close>
            <div className="cui-lightbox-stage" ref={stage}>
              <figure className="cui-lightbox-figure">
                <AttachmentImage
                  alt={image.name}
                  className="cui-lightbox-image"
                  key={image.key}
                  source={image.source}
                />
                <figcaption aria-atomic="true" aria-live="polite" className="cui-lightbox-caption">
                  {lightboxCaption(image.name, index, count)}
                </figcaption>
              </figure>
            </div>
            {count > 1 ? (
              <>
                <button
                  aria-label="Previous image"
                  className="cui-lightbox-nav"
                  data-direction="previous"
                  onClick={() => move(-1)}
                  type="button"
                >
                  <ChevronLeftIcon />
                </button>
                <button
                  aria-label="Next image"
                  className="cui-lightbox-nav"
                  data-direction="next"
                  onClick={() => move(1)}
                  type="button"
                >
                  <ChevronRightIcon />
                </button>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Root>
      )}
    </>
  );
}
