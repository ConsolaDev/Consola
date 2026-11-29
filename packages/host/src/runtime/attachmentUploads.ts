// @effect-diagnostics nodeBuiltinImport:off - The host writes uploads into its attachments folder.
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { ChatAttachment, OrchestrationV2Command } from '@consola/conversation';
import { AttachmentUploadError } from '@consola/conversation/attachmentUpload';
import type {
  AttachmentUploadChunk,
  AttachmentUploadProgress,
  StoredChatAttachment,
} from '@consola/conversation/attachmentUpload';
import { resolveAttachmentRelativePath } from '@consola/orchestration/attachmentPaths.ts';
import {
  createAttachmentId,
  resolveAttachmentPath,
} from '@consola/orchestration/attachmentStore.ts';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import type * as Scope from 'effect/Scope';
import {
  decideChunk,
  decideNamedAttachments,
  decideStore,
  factsOf,
  IMAGE_SIGNATURE_BYTES,
  storedMimeType,
  SWEEP_EVERY_MS,
  UNSENT_KEEP_MS,
  UPLOAD_IDLE_MS,
  UPLOAD_MAX_MS,
} from '../core/attachmentUpload.ts';
import type { UploadFacts } from '../core/attachmentUpload.ts';

/**
 * A session's uploaded attachments (CON-232): the chunks `attachments.upload` carries, written
 * into the orchestration's attachments folder (`ServerConfig.attachmentsDir`, the host's state,
 * never the session's folder) where the harnesses read an attachment from
 * (`resolveAttachmentPath`), and the attachments a message may name. The decisions are
 * `core/attachmentUpload.ts`'s; this does them.
 *
 * An upload is written to `upload-<uploadId>.part`, opened once with `wx` (it must not exist, so
 * nothing already there, a link included, is written through), and renamed into place once whole,
 * under a new id of the thread's (`createAttachmentId`). What it holds lives in memory: a host that
 * restarts forgets its uploads, and a message naming one is refused, to be attached again.
 * Closing the session drops what no message named; partial files a host killed outright left are
 * swept by the orchestration as it starts (`sweepStalePendingAttachments`, every `.part` file an
 * hour old).
 */
export type AttachmentUploads = {
  /** Takes one chunk of an upload, as `decideChunk` decides. */
  receive(
    chunk: AttachmentUploadChunk,
  ): Effect.Effect<AttachmentUploadProgress, AttachmentUploadError>;
  /**
   * The attachments a message to `threadId` may carry in place of `named`, as the host stored them
   * (`decideNamedAttachments`), or why it may not.
   */
  resolve(
    threadId: string,
    named: readonly ChatAttachment[],
  ): Effect.Effect<
    | { readonly ok: true; readonly attachments: StoredChatAttachment[] }
    | { readonly ok: false; readonly message: string }
  >;
  /** A message naming `attachments` was taken: they are kept for as long as the host runs. */
  sent(attachments: readonly StoredChatAttachment[]): Effect.Effect<void>;
};

type Receiving = {
  readonly phase: 'receiving';
  readonly facts: UploadFacts;
  receivedBytes: number;
  readonly head: Uint8Array;
  readonly partPath: string;
  readonly file: FileHandle;
  readonly startedMs: number;
  touchedMs: number;
};

type Stored = {
  readonly phase: 'stored';
  readonly facts: UploadFacts;
  readonly attachment: StoredChatAttachment;
  readonly path: string;
  storedMs: number;
  sent: boolean;
};

const failed = (message: string) => new AttachmentUploadError({ reason: 'failed', message });

const fsTry = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => failed(`The host could not ${what}.`) });

const SWEEP_EVERY = Duration.millis(SWEEP_EVERY_MS);

const forget = (path: string) => Effect.promise(() => rm(path, { force: true }).catch(() => {}));

export const makeAttachmentUploads = Effect.fn('AttachmentUploads.make')(function* (
  attachmentsDir: string,
  /** How often what went quiet is dropped on a timer (`SWEEP_EVERY_MS`; a test may wait longer). */
  sweepEvery: Duration.Duration = SWEEP_EVERY,
): Effect.fn.Return<AttachmentUploads, never, Scope.Scope> {
  const uploads = new Map<string, Receiving | Stored>();
  const byAttachmentId = new Map<string, Stored>();
  const lock = yield* Semaphore.make(1);

  const drop = Effect.fn('AttachmentUploads.drop')(function* (
    uploadId: string,
    upload: Receiving | Stored,
  ) {
    uploads.delete(uploadId);
    if (upload.phase === 'receiving') {
      yield* Effect.promise(() => upload.file.close().catch(() => {}));
      yield* forget(upload.partPath);
    } else {
      byAttachmentId.delete(upload.attachment.id);
      yield* forget(upload.path);
    }
  });

  /**
   * Drops what went quiet: an upload with no chunk for ten minutes or not whole after half an
   * hour, an unsent one after an hour.
   * Run under the lock, on a timer and before every chunk and every message.
   */
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [uploadId, upload] of [...uploads]) {
      const stale =
        upload.phase === 'receiving'
          ? now - upload.touchedMs > UPLOAD_IDLE_MS || now - upload.startedMs > UPLOAD_MAX_MS
          : !upload.sent && now - upload.storedMs > UNSENT_KEEP_MS;
      if (stale) yield* drop(uploadId, upload);
    }
  });

  const unsent = () => {
    let receiving = 0;
    let unsentBytes = 0;
    for (const upload of uploads.values()) {
      if (upload.phase === 'receiving') receiving += 1;
      if (upload.phase === 'receiving' || !upload.sent) unsentBytes += upload.facts.sizeBytes;
    }
    return { receiving, unsentBytes };
  };

  const openUpload = Effect.fn('AttachmentUploads.open')(function* (chunk: AttachmentUploadChunk) {
    const partPath = resolveAttachmentRelativePath({
      attachmentsDir,
      relativePath: `upload-${chunk.uploadId}.part`,
    });
    if (partPath === null) return yield* failed('The host could not place the upload.');
    const file = yield* fsTry('start the upload', () => open(partPath, 'wx', 0o600));
    const now = yield* Clock.currentTimeMillis;
    const receiving: Receiving = {
      phase: 'receiving',
      facts: factsOf(chunk),
      receivedBytes: 0,
      head: new Uint8Array(IMAGE_SIGNATURE_BYTES),
      partPath,
      file,
      startedMs: now,
      touchedMs: now,
    };
    uploads.set(chunk.uploadId, receiving);
    return receiving;
  });

  const store = Effect.fn('AttachmentUploads.store')(function* (
    uploadId: string,
    upload: Receiving,
  ) {
    const refusal = decideStore(upload.facts, upload.head);
    if (refusal !== null) {
      yield* drop(uploadId, upload);
      return yield* refusal.kind === 'refuse'
        ? new AttachmentUploadError({ reason: refusal.reason, message: refusal.message })
        : failed('The host could not store the upload.');
    }
    const id = createAttachmentId(upload.facts.threadId);
    const { facts } = upload;
    const attachment: StoredChatAttachment | null =
      id === null
        ? null
        : facts.type === 'image'
          ? {
              type: 'image',
              id,
              name: facts.name,
              mimeType: facts.mimeType,
              sizeBytes: facts.sizeBytes,
            }
          : {
              type: 'file',
              id,
              name: facts.name,
              mimeType: storedMimeType(facts),
              sizeBytes: facts.sizeBytes,
            };
    const path = attachment === null ? null : resolveAttachmentPath({ attachmentsDir, attachment });
    if (attachment === null || path === null) {
      yield* drop(uploadId, upload);
      return yield* failed('The host could not place the upload.');
    }
    yield* fsTry('finish the upload', () => upload.file.close());
    yield* fsTry('store the upload', () => rename(upload.partPath, path)).pipe(
      Effect.tapError(() => forget(upload.partPath)),
      Effect.tapError(() => Effect.sync(() => uploads.delete(uploadId))),
    );
    const stored: Stored = {
      phase: 'stored',
      facts,
      attachment,
      path,
      storedMs: yield* Clock.currentTimeMillis,
      sent: false,
    };
    uploads.set(uploadId, stored);
    byAttachmentId.set(attachment.id, stored);
    return { status: 'stored', attachment } satisfies AttachmentUploadProgress;
  });

  const take = Effect.fn('AttachmentUploads.take')(function* (
    chunk: AttachmentUploadChunk,
  ): Effect.fn.Return<AttachmentUploadProgress, AttachmentUploadError> {
    yield* sweep;
    let upload = uploads.get(chunk.uploadId);
    let decision = decideChunk({ upload, chunk, ...unsent() });
    if (decision.kind === 'open') {
      upload = yield* openUpload(chunk);
      decision = decideChunk({ upload, chunk, ...unsent() });
    }
    switch (decision.kind) {
      case 'refuse':
        return yield* new AttachmentUploadError({
          reason: decision.reason,
          message: decision.message,
        });
      case 'answer':
      case 'open':
        return decision.kind === 'answer'
          ? decision.progress
          : yield* failed('The host could not start the upload.');
      case 'write': {
        const receiving = upload;
        if (receiving?.phase !== 'receiving') {
          return yield* failed('The host could not write the upload.');
        }
        const { data } = chunk;
        yield* fsTry('write the upload', () =>
          receiving.file.write(data, 0, data.length, decision.offset),
        ).pipe(Effect.tapError(() => drop(chunk.uploadId, receiving)));
        if (decision.offset < IMAGE_SIGNATURE_BYTES) {
          receiving.head.set(
            data.subarray(0, IMAGE_SIGNATURE_BYTES - decision.offset),
            decision.offset,
          );
        }
        receiving.receivedBytes += data.length;
        receiving.touchedMs = yield* Clock.currentTimeMillis;
        if (decision.completes) return yield* store(chunk.uploadId, receiving);
        return { status: 'receiving', receivedBytes: receiving.receivedBytes };
      }
    }
  });

  // What went quiet goes on a timer too, so a session nobody writes to keeps no bytes past their
  // time; a chunk and a message sweep first besides, so neither ever sees one.
  yield* Effect.sleep(sweepEvery).pipe(
    Effect.andThen(lock.withPermits(1)(sweep)),
    Effect.forever,
    Effect.forkScoped,
  );

  // When the session closes, uploads under way and stored ones no message named leave no file
  // (nothing could name them now: the store goes with the session), and no chunk is taken after.
  // What a message named stays, as the thread names it.
  let closed = false;
  yield* Effect.addFinalizer(() =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        closed = true;
        yield* Effect.forEach(
          [...uploads].filter(([, upload]) => upload.phase === 'receiving' || !upload.sent),
          ([uploadId, upload]) => drop(uploadId, upload),
          { discard: true },
        );
      }),
    ),
  );

  return {
    receive: (chunk) =>
      lock.withPermits(1)(
        Effect.suspend(() =>
          closed
            ? Effect.fail(failed('The session is closed: it takes no more uploads.'))
            : take(chunk),
        ),
      ),
    resolve: (threadId, named) =>
      lock.withPermits(1)(
        // Swept first: an upload unsent for its hour is gone, whenever the sweep last ran.
        sweep.pipe(
          Effect.andThen(
            Effect.sync(() =>
              decideNamedAttachments(named, (id) => {
                const stored = byAttachmentId.get(id);
                return stored?.facts.threadId === threadId ? stored.attachment : undefined;
              }),
            ),
          ),
        ),
      ),
    sent: (attachments) =>
      lock.withPermits(1)(
        Effect.sync(() => {
          for (const attachment of attachments) {
            const stored = byAttachmentId.get(attachment.id);
            if (stored !== undefined) stored.sent = true;
          }
        }),
      ),
  };
});

/**
 * `command` with the host's own copy of every attachment it names (a message's `attachments`, an
 * answer's `attachmentsByQuestionId`), and those copies, or why it may not name one. A command
 * that names none is itself.
 */
export const withStoredAttachments = Effect.fn('AttachmentUploads.withStoredAttachments')(
  function* (uploads: AttachmentUploads, command: OrchestrationV2Command) {
    type Checked =
      | {
          readonly ok: true;
          readonly command: OrchestrationV2Command;
          readonly named: readonly StoredChatAttachment[];
        }
      | { readonly ok: false; readonly message: string };
    if (command.type === 'message.dispatch' && command.attachments.length > 0) {
      const resolved = yield* uploads.resolve(command.threadId, command.attachments);
      if (!resolved.ok) return resolved satisfies Checked;
      return {
        ok: true,
        command: { ...command, attachments: resolved.attachments },
        named: resolved.attachments,
      } satisfies Checked;
    }
    if (command.type === 'runtime-request.respond' && command.attachmentsByQuestionId) {
      // One answer's attachments go to the harness together, whichever question each answers, so
      // they are judged together: what one message may carry, each named once.
      const questions = Object.entries(command.attachmentsByQuestionId);
      const resolved = yield* uploads.resolve(
        command.threadId,
        questions.flatMap(([, attachments]) => attachments),
      );
      if (!resolved.ok) return resolved satisfies Checked;
      const byQuestion: Record<string, StoredChatAttachment[]> = {};
      let next = 0;
      for (const [questionId, attachments] of questions) {
        byQuestion[questionId] = resolved.attachments.slice(next, next + attachments.length);
        next += attachments.length;
      }
      return {
        ok: true,
        command: { ...command, attachmentsByQuestionId: byQuestion },
        named: resolved.attachments,
      } satisfies Checked;
    }
    return { ok: true, command, named: [] } satisfies Checked;
  },
);
