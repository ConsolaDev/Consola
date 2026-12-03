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
import { useStepImages } from './reads.ts';

export function StepImages({ images }: { readonly images: readonly StepImage[] }) {
  const loaded = useStepImages(images);
  const [shown, setShown] = useState<number | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const drawn: LightboxImage[] = [];
  for (const { key, name } of images) {
    const file = loaded.get(key);
    if (file !== null && file !== undefined) drawn.push({ key, name, source: { file } });
  }
  const held = images.filter(({ key }) => loaded.get(key) !== null);
  if (held.length === 0) return null;
  const showing = shown !== null && shown < drawn.length ? shown : null;
  return (
    <>
      <ul aria-label="Images" className="cui-log-images">
        {held.map(({ key, name }) => {
          const index = drawn.findIndex((image) => image.key === key);
          const image = drawn[index];
          return (
            <li key={key}>
              {image === undefined ? (
                <span className="cui-log-image-place" role="img" aria-label={`Loading ${name}`} />
              ) : (
                <button
                  aria-label={`Preview ${name}`}
                  className="cui-log-image"
                  onClick={() => setShown(index)}
                  ref={(node) => {
                    if (node === null) return;
                    buttons.current.set(key, node);
                    return () => {
                      buttons.current.delete(key);
                    };
                  }}
                  type="button"
                >
                  <AttachmentImage
                    alt={name}
                    className="cui-log-image-drawn"
                    source={image.source}
                  />
                  <span aria-hidden="true" className="cui-log-image-zoom">
                    <ZoomInIcon />
                  </span>
                </button>
              )}
            </li>
          );
        })}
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
