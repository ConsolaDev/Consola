// @effect-diagnostics nodeBuiltinImport:off - It writes saved documents, a link and a folder on disk.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { readSavedAppDocument } from './threadRuntime.ts';

describe('a saved MCP app document, read for the record', () => {
  let folder = '';
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'sprocket-attachments-'));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('is its bytes, as saved, up to the largest document a record names', async () => {
    const html = '﻿<!doctype html><p>Sprocket</p>';
    await writeFile(join(folder, 'html-1.html'), html);
    expect(
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(
        (await readSavedAppDocument(join(folder, 'html-1.html'))) ?? new Uint8Array(),
      ),
    ).toBe(html);
    await writeFile(
      join(folder, 'html-2.html'),
      new Uint8Array(CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES),
    );
    expect((await readSavedAppDocument(join(folder, 'html-2.html')))?.byteLength).toBe(
      CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES,
    );
  });

  it('is none for a file past that, a link, or a folder, and never follows the link', async () => {
    await writeFile(
      join(folder, 'html-1.html'),
      new Uint8Array(CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES + 1),
    );
    expect(await readSavedAppDocument(join(folder, 'html-1.html'))).toBeNull();
    const outside = join(folder, 'outside.txt');
    await writeFile(outside, 'a secret the attachments folder does not hold');
    await symlink(outside, join(folder, 'html-2.html'));
    await expect(readSavedAppDocument(join(folder, 'html-2.html'))).rejects.toThrow();
    await mkdir(join(folder, 'html-3.html'));
    expect(await readSavedAppDocument(join(folder, 'html-3.html'))).toBeNull();
  });
});
