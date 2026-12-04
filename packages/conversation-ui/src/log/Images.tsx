/**
 * The images a step opened or returned, under its row: loaded through the app as bytes, drawn from
 * `blob:` URLs the view makes and releases (`AttachmentImage`), and opened over the window in the
 * lightbox. A place is held while one loads; one that cannot load is left out.
 */
import { useRef, useState } from 'react';

import { AttachmentImage } from '../attachments/AttachmentImage.tsx';
import { ZoomInIcon } from '../attachments/icons.tsx';
import { AttachmentLightbox } from '../attachments/Lightbox.tsx';
import type { LightboxImage } from '../attachments/Lightbox.tsx';
import type { StepImage } from '../timeline/entries.ts';
import { TRY_AGAIN } from './CommandOutput.tsx';
import { useStepImages } from './reads.ts';

export function StepImages({ images }: { readonly images: readonly StepImage[] }) {
  const { stateOf, retry } = useStepImages(images);
  const [shown, setShown] = useState<number | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const placed = images.flatMap((image) => {
    const read = stateOf(image);
    return read.state === 'none' ? [] : [{ image, read }];
  });
  const drawn: LightboxImage[] = placed.flatMap(({ image, read }) =>
    read.state === 'ready'
      ? [{ key: image.key, name: image.name, source: { file: read.blob } }]
      : [],
  );
  if (placed.length === 0) return null;
  const showing = shown !== null && shown < drawn.length ? shown : null;
  return (
    <>
      <ul aria-label="Images" className="cui-log-images">
        {placed.map(({ image, read }) => (
          <li key={image.key}>
            {read.state === 'ready' ? (
              <button
                aria-label={`Preview ${image.name}`}
                className="cui-log-image"
                onClick={() => setShown(drawn.findIndex((each) => each.key === image.key))}
                ref={(node) => {
                  if (node === null) return;
                  buttons.current.set(image.key, node);
                  return () => {
                    buttons.current.delete(image.key);
                  };
                }}
                type="button"
              >
                <AttachmentImage
                  alt={image.name}
                  className="cui-log-image-drawn"
                  source={{ file: read.blob }}
                />
                <span aria-hidden="true" className="cui-log-image-zoom">
                  <ZoomInIcon />
                </span>
              </button>
            ) : read.state === 'failed' ? (
              <button
                aria-label={`${TRY_AGAIN}: ${image.name}`}
                className="cui-log-image-place"
                data-failed=""
                onClick={() => retry(image)}
                type="button"
              >
                {TRY_AGAIN}
              </button>
            ) : (
              <span
                aria-label={`Loading ${image.name}`}
                className="cui-log-image-place"
                role="img"
              />
            )}
          </li>
        ))}
      </ul>
      {showing === null ? null : (
        <AttachmentLightbox
          images={drawn}
          index={showing}
          onClose={() => setShown(null)}
          onIndexChange={setShown}
          returnFocus={(index) => {
            const key = drawn[index]?.key;
            if (key !== undefined) buttons.current.get(key)?.focus();
          }}
        />
      )}
    </>
  );
}
