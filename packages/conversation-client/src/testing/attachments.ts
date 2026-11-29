/** A file to attach, as a page hands one in, for the tests that upload one to a replay host. */
import type { AttachmentToUpload } from '../operations/commands.ts';

/** A PNG's signature, then filler: the host reads only what an image starts with. */
export const pngBytes = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let index = 8; index < size; index += 1) bytes[index] = index % 251;
  return bytes;
};

/** `bytes` as an image to attach, every read it is asked for recorded in `reads`. */
export const imageToUpload = (
  bytes: Uint8Array,
  uploadId: string,
  reads: Array<readonly [number, number]>,
): AttachmentToUpload => ({
  uploadId,
  type: 'image',
  name: 'catalog-portal.png',
  mimeType: 'image/png',
  sizeBytes: bytes.length,
  read: async (offset, length) => {
    reads.push([offset, length]);
    return bytes.slice(offset, offset + length);
  },
});
