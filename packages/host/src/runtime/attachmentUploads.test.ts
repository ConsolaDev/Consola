// @effect-diagnostics nodeBuiltinImport:off - The test reads what the host wrote.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandId, MessageId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2Command } from '@consola/conversation';
import type { AttachmentUploadChunk } from '@consola/conversation/attachmentUpload';
import { resolveAttachmentPath } from '@consola/orchestration/attachmentStore.ts';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as TestClock from 'effect/testing/TestClock';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import {
  SWEEP_EVERY_MS,
  UNSENT_KEEP_MS,
  UPLOAD_IDLE_MS,
  UPLOAD_MAX_MS,
} from '../core/attachmentUpload.ts';
import {
  dispatchWithStoredAttachments,
  makeAttachmentUploads,
  withStoredAttachments,
} from './attachmentUploads.ts';

const THREAD = ThreadId.make('sprocket-session');
const UPLOAD = '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';
const OTHER_UPLOAD = '0b0e5c3a-6a1f-4e2d-8c9b-7f6e5d4c3b2a';

/** A PNG's signature, then `size - 8` bytes of filler: what a PNG starts with is all that is read. */
const png = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let index = 8; index < size; index += 1) bytes[index] = index % 251;
  return bytes;
};

const chunkOf = (
  bytes: Uint8Array,
  offset: number,
  length: number,
  fields: Partial<AttachmentUploadChunk> = {},
): AttachmentUploadChunk =>
  ({
    threadId: THREAD,
    uploadId: UPLOAD,
    type: 'image',
    name: 'catalog-portal.png',
    mimeType: 'image/png',
    sizeBytes: bytes.length,
    offset,
    data: bytes.subarray(offset, offset + length),
    ...fields,
  }) as AttachmentUploadChunk;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const attachmentsDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'consola-uploads-'));
  dirs.push(dir);
  return dir;
};

const run = <A, E>(effect: Effect.Effect<A, E, import('effect/Scope').Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

/** Waits, on the live clock, for a sweep the test clock woke to finish deleting what it drops. */
const filesBecome = (dir: string, names: readonly string[]) =>
  TestClock.withLive(
    Effect.gen(function* () {
      for (let tries = 0; tries < 200; tries += 1) {
        if (readdirSync(dir).sort().join('\n') === [...names].sort().join('\n')) return;
        yield* Effect.sleep(Duration.millis(10));
      }
      expect(readdirSync(dir).sort()).toEqual([...names].sort());
    }),
  );

const message = (attachments: unknown[]): OrchestrationV2Command =>
  ({
    type: 'message.dispatch',
    createdBy: 'user',
    creationSource: 'web',
    commandId: CommandId.make('command-1'),
    threadId: THREAD,
    messageId: MessageId.make('message-1'),
    text: 'Look at this.',
    attachments,
    dispatchMode: { type: 'start_immediately' },
  }) as OrchestrationV2Command;

describe('AttachmentUploads', () => {
  it('stores an image sent in chunks where the harnesses read it, and answers it again', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const bytes = png(70_000);
        expect(yield* uploads.receive(chunkOf(bytes, 0, 0))).toEqual({
          status: 'receiving',
          receivedBytes: 0,
        });
        expect(yield* uploads.receive(chunkOf(bytes, 0, 40_000))).toEqual({
          status: 'receiving',
          receivedBytes: 40_000,
        });
        // A resend after a lost socket writes nothing, and says where to go on from.
        expect(yield* uploads.receive(chunkOf(bytes, 0, 40_000))).toEqual({
          status: 'receiving',
          receivedBytes: 40_000,
        });
        const stored = yield* uploads.receive(chunkOf(bytes, 40_000, 30_000));
        if (stored.status !== 'stored') throw new Error('not stored');
        expect(stored.attachment).toMatchObject({
          type: 'image',
          name: 'catalog-portal.png',
          mimeType: 'image/png',
          sizeBytes: 70_000,
        });
        expect(stored.attachment.id).toMatch(/^sprocket-session-[0-9a-f-]{36}$/);
        const path = resolveAttachmentPath({ attachmentsDir: dir, attachment: stored.attachment });
        expect(path).not.toBeNull();
        expect(new Uint8Array(readFileSync(path ?? ''))).toEqual(bytes);
        expect(readdirSync(dir)).toEqual([`${stored.attachment.id}.png`]);
        // The same upload again, as a message sent again uploads it: the same attachment.
        expect(yield* uploads.receive(chunkOf(bytes, 0, 0))).toEqual(stored);
      }),
    ));

  it('refuses an image whose bytes are not that image, and keeps nothing of it', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        const exit = yield* uploads.receive(chunkOf(svg, 0, svg.length)).pipe(Effect.exit);
        const error = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
        expect(Option.getOrUndefined(error)).toMatchObject({ reason: 'not-an-image' });
        expect(readdirSync(dir)).toEqual([]);
      }),
    ));

  it('stores a file that says it is an image (an SVG) as unchecked bytes, never as an image', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
        const stored = yield* uploads.receive(
          chunkOf(svg, 0, svg.length, {
            type: 'file',
            name: 'logo.svg',
            mimeType: 'image/svg+xml',
          }),
        );
        if (stored.status !== 'stored') throw new Error('not stored');
        expect(stored.attachment).toMatchObject({
          type: 'file',
          name: 'logo.svg',
          mimeType: 'application/octet-stream',
        });
        // Sent again, the same chunk is answered with what was stored.
        const again = yield* uploads.receive(
          chunkOf(svg, 0, 0, { type: 'file', name: 'logo.svg', mimeType: 'image/svg+xml' }),
        );
        expect(again).toEqual(stored);
        expect(yield* withStoredAttachments(uploads, message([stored.attachment]))).toMatchObject({
          ok: true,
        });
        const path = resolveAttachmentPath({ attachmentsDir: dir, attachment: stored.attachment });
        expect(path === null ? null : readFileSync(path, 'utf8')).toBe(
          new TextDecoder().decode(svg),
        );
      }),
    ));

  it('never writes through a file already at the upload’s place', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const outside = attachmentsDir();
        symlinkSync(join(outside, 'target'), join(dir, `upload-${UPLOAD}.part`));
        const uploads = yield* makeAttachmentUploads(dir);
        const exit = yield* uploads.receive(chunkOf(png(100), 0, 100)).pipe(Effect.exit);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(existsSync(join(outside, 'target'))).toBe(false);
      }),
    ));

  it('lets a message name only what it stored for the thread, as it stored it', () =>
    run(
      Effect.gen(function* () {
        const uploads = yield* makeAttachmentUploads(attachmentsDir());
        const bytes = png(100);
        const stored = yield* uploads.receive(chunkOf(bytes, 0, 100));
        if (stored.status !== 'stored') throw new Error('not stored');

        const named = yield* withStoredAttachments(
          uploads,
          message([{ ...stored.attachment, source: { kind: 'snap-shot' } }]),
        );
        expect(named).toMatchObject({ ok: true, named: [stored.attachment] });
        expect(named.ok && named.command).toMatchObject({ attachments: [stored.attachment] });

        const unknown = yield* withStoredAttachments(
          uploads,
          message([{ ...stored.attachment, id: 'sprocket-session-elsewhere' }]),
        );
        expect(unknown).toMatchObject({ ok: false });
        const otherThread = yield* withStoredAttachments(uploads, {
          ...message([stored.attachment]),
          threadId: ThreadId.make('another-session'),
        } as OrchestrationV2Command);
        expect(otherThread).toMatchObject({ ok: false });
        expect(yield* withStoredAttachments(uploads, message([]))).toMatchObject({ ok: true });
      }),
    ));

  it('refuses an attachment named twice, in a message or across an answer’s questions', () =>
    run(
      Effect.gen(function* () {
        const uploads = yield* makeAttachmentUploads(attachmentsDir());
        const stored = yield* uploads.receive(chunkOf(png(100), 0, 100));
        const other = yield* uploads.receive(chunkOf(png(120), 0, 120, { uploadId: OTHER_UPLOAD }));
        if (stored.status !== 'stored' || other.status !== 'stored') throw new Error('not stored');

        expect(
          yield* withStoredAttachments(uploads, message([stored.attachment, stored.attachment])),
        ).toMatchObject({ ok: false, message: expect.stringMatching(/twice/) });

        const answer = (attachmentsByQuestionId: Record<string, unknown[]>) =>
          ({
            type: 'runtime-request.respond',
            commandId: CommandId.make('command-2'),
            threadId: THREAD,
            requestId: 'request-1',
            answers: {},
            attachmentsByQuestionId,
          }) as unknown as OrchestrationV2Command;
        expect(
          yield* withStoredAttachments(
            uploads,
            answer({ first: [stored.attachment], second: [stored.attachment] }),
          ),
        ).toMatchObject({ ok: false, message: expect.stringMatching(/twice/) });
        const both = yield* withStoredAttachments(
          uploads,
          answer({ first: [stored.attachment], second: [other.attachment] }),
        );
        expect(both).toMatchObject({
          ok: true,
          named: [stored.attachment, other.attachment],
        });
        expect(both.ok && both.command).toMatchObject({
          attachmentsByQuestionId: { first: [stored.attachment], second: [other.attachment] },
        });
      }),
    ));

  it('holds what a dispatch names until it settles, keeps it unless refused, and an interrupt or a failed read after keeps it too', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const storeOne = (uploadId: string, size: number) =>
          uploads.receive(chunkOf(png(size), 0, size, { uploadId })).pipe(
            Effect.map((progress) => {
              if (progress.status !== 'stored') throw new Error('not stored');
              return progress.attachment;
            }),
          );
        const pastTheHour = TestClock.adjust(Duration.millis(UNSENT_KEEP_MS + SWEEP_EVERY_MS + 1));
        const fileOf = (attachment: { readonly id: string }) => `${attachment.id}.png`;

        // Held while the dispatch runs: an hour passes, the timer sweeps, and the file stays.
        const held = yield* storeOne(UPLOAD, 100);
        const taking = yield* Deferred.make<void>();
        const fiber = yield* dispatchWithStoredAttachments(uploads, message([held]), () =>
          Deferred.await(taking),
        ).pipe(Effect.forkChild);
        yield* TestClock.withLive(Effect.sleep(Duration.millis(20)));
        yield* pastTheHour;
        yield* Deferred.succeed(taking, undefined);
        expect(yield* Fiber.join(fiber)).toMatchObject({ ok: true });

        // Taken, then the read of the thread after it fails: kept.
        const readFails = yield* storeOne(OTHER_UPLOAD, 110);
        const afterRead = yield* dispatchWithStoredAttachments(uploads, message([readFails]), () =>
          Effect.succeed({ sequence: 1 }),
        ).pipe(Effect.andThen(Effect.fail('the read failed')), Effect.exit);
        expect(Exit.isFailure(afterRead)).toBe(true);

        // Interrupted mid-dispatch (a client's timeout): whether it was taken is unknown, so kept.
        const interrupted = yield* storeOne('1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', 120);
        const hanging = yield* dispatchWithStoredAttachments(
          uploads,
          message([interrupted]),
          () => Effect.never,
        ).pipe(Effect.forkChild);
        yield* TestClock.withLive(Effect.sleep(Duration.millis(20)));
        yield* Fiber.interrupt(hanging);

        // Refused by the orchestration: unsent again, so its hour drops it.
        const refused = yield* storeOne('2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e', 130);
        const refusal = yield* dispatchWithStoredAttachments(uploads, message([refused]), () =>
          Effect.fail('refused'),
        ).pipe(Effect.exit);
        expect(Exit.isFailure(refusal)).toBe(true);

        yield* pastTheHour;
        yield* filesBecome(dir, [held, readFails, interrupted].map(fileOf));
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it('drops an upload gone quiet, and an attachment no message named within the hour', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const sent = png(100);
        const unsent = png(200);
        const quiet = png(300);
        const first = yield* uploads.receive(chunkOf(sent, 0, 100));
        const second = yield* uploads.receive(chunkOf(unsent, 0, 200, { uploadId: OTHER_UPLOAD }));
        if (first.status !== 'stored' || second.status !== 'stored') throw new Error('not stored');
        yield* uploads.sent([first.attachment]);
        yield* uploads.receive(
          chunkOf(quiet, 0, 50, { uploadId: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d' }),
        );
        expect(readdirSync(dir)).toHaveLength(3);

        yield* TestClock.adjust(Duration.millis(Math.max(UPLOAD_IDLE_MS, UNSENT_KEEP_MS) + 1));
        // Any chunk sweeps: here, one asking about the sent upload.
        yield* uploads.receive(chunkOf(sent, 0, 0));
        expect(readdirSync(dir)).toEqual([`${first.attachment.id}.png`]);
        const refused = yield* withStoredAttachments(uploads, message([second.attachment]));
        expect(refused).toMatchObject({ ok: false });
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it('drops what went quiet on its own timer, and a message never names one unsent for its hour', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir);
        const stored = yield* uploads.receive(chunkOf(png(100), 0, 100));
        if (stored.status !== 'stored') throw new Error('not stored');
        yield* uploads.receive(chunkOf(png(300), 0, 50, { uploadId: OTHER_UPLOAD }));
        // No chunk and no message: the timer drops the quiet upload, then the unsent one.
        yield* TestClock.adjust(Duration.millis(UPLOAD_IDLE_MS + SWEEP_EVERY_MS + 1));
        yield* filesBecome(dir, [`${stored.attachment.id}.png`]);
        yield* TestClock.adjust(Duration.millis(UNSENT_KEEP_MS));
        yield* filesBecome(dir, []);
        expect(yield* withStoredAttachments(uploads, message([stored.attachment]))).toMatchObject({
          ok: false,
        });
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it('drops an upload not whole within its half hour, however often a chunk comes', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        const uploads = yield* makeAttachmentUploads(dir, Duration.infinity);
        const bytes = png(100);
        // A byte every nine minutes: never idle for ten, never whole.
        let offset = 0;
        for (; offset * 9 * 60 * 1000 < UPLOAD_MAX_MS; offset += 1) {
          const progress = yield* uploads.receive(chunkOf(bytes, offset, 1));
          expect(progress).toEqual({ status: 'receiving', receivedBytes: offset + 1 });
          yield* TestClock.adjust(Duration.minutes(9));
        }
        // Past its half hour the next chunk finds it gone, and starts it over from nothing.
        expect(yield* uploads.receive(chunkOf(bytes, offset, 1))).toEqual({
          status: 'receiving',
          receivedBytes: 0,
        });
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it('sweeps before a message names an upload, whenever the timer last ran', () =>
    run(
      Effect.gen(function* () {
        const dir = attachmentsDir();
        // A timer that never fires: only the message's own sweep runs.
        const uploads = yield* makeAttachmentUploads(dir, Duration.infinity);
        const stored = yield* uploads.receive(chunkOf(png(100), 0, 100));
        if (stored.status !== 'stored') throw new Error('not stored');
        yield* TestClock.adjust(Duration.millis(UNSENT_KEEP_MS + 1));
        expect(readdirSync(dir)).toEqual([`${stored.attachment.id}.png`]);
        expect(yield* withStoredAttachments(uploads, message([stored.attachment]))).toMatchObject({
          ok: false,
        });
        expect(readdirSync(dir)).toEqual([]);
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it('leaves no partial file and no unsent one once the session closes, and keeps what was sent', async () => {
    const dir = attachmentsDir();
    let sentName = '';
    await run(
      Effect.gen(function* () {
        const uploads = yield* makeAttachmentUploads(dir);
        const sent = yield* uploads.receive(chunkOf(png(100), 0, 100));
        const unsent = yield* uploads.receive(
          chunkOf(png(120), 0, 120, { uploadId: OTHER_UPLOAD }),
        );
        if (sent.status !== 'stored' || unsent.status !== 'stored') throw new Error('not stored');
        yield* uploads.sent([sent.attachment]);
        sentName = `${sent.attachment.id}.png`;
        yield* uploads.receive(
          chunkOf(png(100), 0, 50, { uploadId: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d' }),
        );
        expect(readdirSync(dir)).toHaveLength(3);
      }),
    );
    expect(readdirSync(dir)).toEqual([sentName]);
  });

  it('keeps an attachment a dispatch under way names when its session closes', async () => {
    const dir = attachmentsDir();
    let kept = '';
    await run(
      Effect.gen(function* () {
        const uploads = yield* makeAttachmentUploads(dir);
        const stored = yield* uploads.receive(chunkOf(png(100), 0, 100));
        if (stored.status !== 'stored') throw new Error('not stored');
        kept = `${stored.attachment.id}.png`;
        yield* dispatchWithStoredAttachments(
          uploads,
          message([stored.attachment]),
          () => Effect.never,
        ).pipe(Effect.forkScoped);
        yield* Effect.sleep(Duration.millis(20));
      }),
    );
    expect(readdirSync(dir)).toEqual([kept]);
  });

  it('takes no chunk once its session has closed', async () => {
    const dir = attachmentsDir();
    const uploads = await run(makeAttachmentUploads(dir));
    const exit = await Effect.runPromiseExit(uploads.receive(chunkOf(png(100), 0, 50)));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});
