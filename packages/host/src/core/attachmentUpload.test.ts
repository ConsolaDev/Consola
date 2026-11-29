import { ThreadId } from '@consola/conversation';
import { ATTACHMENT_MESSAGE_MAX_BYTES } from '@consola/conversation/attachmentUpload';
import type {
  AttachmentUploadChunk,
  StoredChatAttachment,
} from '@consola/conversation/attachmentUpload';
import { describe, expect, it } from 'vite-plus/test';
import {
  decideChunk,
  decideNamedAttachments,
  decideStore,
  factsOf,
  MAX_RECEIVING_UPLOADS,
  sniffImageType,
  storedMimeType,
  UNCHECKED_FILE_MIME_TYPE,
  UNSENT_UPLOADS_MAX_BYTES,
} from './attachmentUpload.ts';
import type { UploadPhase } from './attachmentUpload.ts';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];

const chunk = (fields: Partial<AttachmentUploadChunk> = {}): AttachmentUploadChunk =>
  ({
    threadId: ThreadId.make('thread-1'),
    uploadId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
    type: 'image',
    name: 'catalog-portal.png',
    mimeType: 'image/png',
    sizeBytes: 100,
    offset: 0,
    data: new Uint8Array(40),
    ...fields,
  }) as AttachmentUploadChunk;

const receiving = (receivedBytes: number): UploadPhase => ({
  phase: 'receiving',
  facts: factsOf(chunk()),
  receivedBytes,
});

const decide = (upload: UploadPhase | undefined, next: AttachmentUploadChunk, receiving = 0) =>
  decideChunk({ upload, chunk: next, receiving, unsentBytes: 0 });

describe('decideChunk', () => {
  it('opens an upload it does not know, then writes its chunks in order', () => {
    expect(decide(undefined, chunk())).toEqual({ kind: 'open' });
    expect(decide(receiving(0), chunk())).toEqual({ kind: 'write', offset: 0, completes: false });
    expect(decide(receiving(40), chunk({ offset: 40, data: new Uint8Array(60) }))).toEqual({
      kind: 'write',
      offset: 40,
      completes: true,
    });
  });

  it('answers how much it holds for a chunk it has, one past a gap, or one with no bytes', () => {
    const holds = { kind: 'answer', progress: { status: 'receiving', receivedBytes: 40 } };
    expect(decide(receiving(40), chunk())).toEqual(holds);
    expect(decide(receiving(40), chunk({ offset: 80 }))).toEqual(holds);
    expect(decide(receiving(40), chunk({ offset: 40, data: new Uint8Array(0) }))).toEqual(holds);
  });

  it('never writes past the file the upload described', () => {
    expect(decide(receiving(80), chunk({ offset: 80, data: new Uint8Array(21) }))).toMatchObject({
      kind: 'refuse',
      reason: 'too-large',
    });
  });

  it('refuses an id already used for another file', () => {
    expect(decide(receiving(0), chunk({ name: 'other.png' }))).toMatchObject({
      kind: 'refuse',
      reason: 'conflict',
    });
    expect(decide(receiving(0), chunk({ threadId: ThreadId.make('thread-2') }))).toMatchObject({
      reason: 'conflict',
    });
  });

  it('answers a stored upload with what it stored, writing nothing', () => {
    const attachment = {
      type: 'image',
      id: 'thread-1-6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
      name: 'catalog-portal.png',
      mimeType: 'image/png',
      sizeBytes: 100,
    } as const;
    expect(
      decide({ phase: 'stored', facts: factsOf(chunk()), attachment }, chunk({ offset: 0 })),
    ).toEqual({ kind: 'answer', progress: { status: 'stored', attachment } });
  });

  it('takes no new upload past the uploads at once or the bytes held unsent', () => {
    expect(decide(undefined, chunk(), MAX_RECEIVING_UPLOADS)).toMatchObject({ reason: 'busy' });
    expect(
      decideChunk({
        upload: undefined,
        chunk: chunk(),
        receiving: 0,
        unsentBytes: UNSENT_UPLOADS_MAX_BYTES - 99,
      }),
    ).toMatchObject({ reason: 'busy' });
    // An upload under way goes on, whatever else is held.
    expect(decide(receiving(0), chunk(), MAX_RECEIVING_UPLOADS)).toMatchObject({ kind: 'write' });
  });
});

describe('an image is the image it was sent as', () => {
  it('reads PNG, JPEG, GIF and WebP from their first bytes, and nothing else', () => {
    expect(sniffImageType(new Uint8Array(PNG))).toBe('image/png');
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(new TextEncoder().encode('GIF89a'))).toBe('image/gif');
    expect(sniffImageType(new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WEBP'))).toBe(
      'image/webp',
    );
    expect(
      sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">')),
    ).toBe(null);
    expect(sniffImageType(new TextEncoder().encode('<!doctype html><script>'))).toBe(null);
    expect(sniffImageType(new Uint8Array(0))).toBe(null);
  });

  it('refuses to store an image whose bytes are another type, and stores any file', () => {
    const facts = factsOf(chunk());
    expect(decideStore(facts, new Uint8Array(PNG))).toBeNull();
    expect(decideStore({ ...facts, mimeType: 'image/jpeg' }, new Uint8Array(PNG))).toMatchObject({
      reason: 'not-an-image',
    });
    expect(decideStore(facts, new TextEncoder().encode('<svg>'))).toMatchObject({
      reason: 'not-an-image',
    });
    expect(decideStore({ ...facts, type: 'file', mimeType: 'text/html' }, new Uint8Array(0))).toBe(
      null,
    );
  });
});

describe('storedMimeType', () => {
  it('keeps an image’s type, and stores a file that says it is an image as unchecked bytes', () => {
    const file = (mimeType: string) =>
      storedMimeType(factsOf(chunk({ type: 'file', name: 'logo.svg', mimeType })));
    expect(storedMimeType(factsOf(chunk()))).toBe('image/png');
    expect(file('image/svg+xml')).toBe(UNCHECKED_FILE_MIME_TYPE);
    expect(file('IMAGE/PNG')).toBe(UNCHECKED_FILE_MIME_TYPE);
    expect(file('image/png')).toBe('application/octet-stream');
    expect(file('text/plain')).toBe('text/plain');
    expect(file('application/pdf')).toBe('application/pdf');
  });
});

describe('decideNamedAttachments', () => {
  const stored = {
    type: 'image',
    id: 'thread-1-6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
    name: 'catalog-portal.png',
    mimeType: 'image/png',
    sizeBytes: 100,
  } as const;
  const storedFor = (id: string) => (id === stored.id ? stored : undefined);

  it("carries the host's own copy of each attachment a message names", () => {
    const named = [{ ...stored, source: { kind: 'snap-shot' } }];
    expect(decideNamedAttachments(named, storedFor)).toEqual({ ok: true, attachments: [stored] });
  });

  it('refuses one the host never stored, or one named with other facts', () => {
    expect(decideNamedAttachments([{ ...stored, id: 'thread-1-html' }], storedFor)).toMatchObject({
      ok: false,
    });
    expect(decideNamedAttachments([{ ...stored, type: 'file' }], storedFor)).toMatchObject({
      ok: false,
    });
    expect(decideNamedAttachments([{ ...stored, name: 'page.html' }], storedFor)).toMatchObject({
      ok: false,
    });
    expect(decideNamedAttachments([{ ...stored, sizeBytes: 1 }], storedFor)).toMatchObject({
      ok: false,
    });
  });

  it('refuses one stored attachment named twice, or a thousand times', () => {
    expect(decideNamedAttachments([stored, stored], storedFor)).toEqual({
      ok: false,
      message: 'This message names the same attachment twice. Attach each file once.',
    });
    expect(
      decideNamedAttachments(
        Array.from({ length: 1000 }, () => stored),
        storedFor,
      ),
    ).toMatchObject({ ok: false, message: 'A message carries at most 100 attachments.' });
  });

  it('refuses six stored 50 MiB files together, over what a message carries, which a session holds twice', () => {
    expect(UNSENT_UPLOADS_MAX_BYTES).toBe(2 * ATTACHMENT_MESSAGE_MAX_BYTES);
    const files: StoredChatAttachment[] = Array.from({ length: 6 }, (_, index) => ({
      type: 'file' as const,
      id: `thread-1-archive-${index}`,
      name: `catalog-${index}.zip`,
      mimeType: 'application/zip',
      sizeBytes: 50 * 1024 * 1024,
    }));
    const byId = new Map(files.map((file) => [file.id, file]));
    expect(decideNamedAttachments(files.slice(0, 2), (id) => byId.get(id))).toMatchObject({
      ok: true,
    });
    expect(decideNamedAttachments(files, (id) => byId.get(id))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/at most 128 MiB/),
    });
  });

  it('judges what a message carries together by what the host stored', () => {
    // Nine 10 MiB images, each stored, are over the 80 MiB a message's images may be together.
    const images = Array.from({ length: 9 }, (_, index) => ({
      ...stored,
      id: `thread-1-image-${index}`,
      sizeBytes: 10 * 1024 * 1024,
    }));
    const byId = new Map(images.map((image) => [image.id, image]));
    expect(decideNamedAttachments(images.slice(0, 8), (id) => byId.get(id))).toMatchObject({
      ok: true,
    });
    expect(decideNamedAttachments(images, (id) => byId.get(id))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/80 MiB/),
    });
    // 101 distinct stored files are more than a message carries.
    const files: StoredChatAttachment[] = Array.from({ length: 101 }, (_, index) => ({
      type: 'file' as const,
      id: `thread-1-file-${index}`,
      name: `notes-${index}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 10,
    }));
    const fileById = new Map(files.map((file) => [file.id, file]));
    expect(
      decideNamedAttachments(files.slice(0, 100), (id) => fileById.get(id)),
    ).toMatchObject({ ok: true });
    expect(decideNamedAttachments(files, (id) => fileById.get(id))).toMatchObject({
      ok: false,
    });
  });
});
