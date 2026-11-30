// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from 'node:fs';
import * as NodePath from 'node:path';

import * as NodeServices from '@effect/platform-node/NodeServices';
import { describe, expect, it } from '@effect/vitest';
import * as FileSystem from 'effect/FileSystem';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import { SpawnExecutableResolution } from '@consola/harness-core/server/shell';
import * as Effect from 'effect/Effect';

import { ClaudeCodeNotFoundError } from './ClaudeAdapterV2.ts';
import {
  CLAUDE_DEFAULT_BINARY,
  ClaudeExecutableFileCheck,
  claudeExecutableIsMissing,
  claudeProgramReader,
  claudeProgramWasReplaced,
  isClaudeScriptEntry,
  resolveClaudeSdkExecutablePath,
} from './ClaudeExecutable.ts';

const NPM_DIR = String.raw`C:\Users\dev\AppData\Roaming\npm`;
const NPM_SHIM = `${NPM_DIR}\\claude.cmd`;
const NPM_PACKAGE_EXE = `${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
const NPM_PACKAGE_CLI = `${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
const WINGET_DIR = String.raw`C:\Users\dev\AppData\Local\Microsoft\WinGet`;
const WINGET_SHIM = `${WINGET_DIR}\\Links\\claude.cmd`;
const WINGET_EXE = `${WINGET_DIR}\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe`;

function withWindowsResolution(input: {
  readonly resolvedCommand: string | undefined;
  readonly existingFiles?: readonly string[];
}) {
  const existing = new Set(input.existingFiles ?? []);
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.Platform, 'win32'),
      Effect.provideService(SpawnExecutableResolution, async () => input.resolvedCommand),
      Effect.provideService(ClaudeExecutableFileCheck, (filePath) => existing.has(filePath)),
    );
}

describe('resolveClaudeSdkExecutablePath', () => {
  it.effect('follows an npm launcher shim to the packaged native binary', () =>
    Effect.gen(function* () {
      expect(
        yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
          withWindowsResolution({
            resolvedCommand: NPM_SHIM,
            existingFiles: [NPM_PACKAGE_EXE, NPM_PACKAGE_CLI],
          }),
        ),
      ).toBe(NPM_PACKAGE_EXE);
    }),
  );

  it.effect("follows the WinGet launcher to the package's native binary", () =>
    Effect.gen(function* () {
      expect(
        yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
          withWindowsResolution({ resolvedCommand: WINGET_SHIM, existingFiles: [WINGET_EXE] }),
        ),
      ).toBe(WINGET_EXE);
    }),
  );

  it.effect('follows .bat and .ps1 launcher shims the same way', () =>
    Effect.gen(function* () {
      for (const shim of [`${NPM_DIR}\\claude.bat`, `${NPM_DIR}\\claude.ps1`]) {
        expect(
          yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
            withWindowsResolution({
              resolvedCommand: shim,
              existingFiles: [NPM_PACKAGE_EXE],
            }),
          ),
        ).toBe(NPM_PACKAGE_EXE);
      }
    }),
  );

  it.effect('normalizes mixed-case shim extensions before matching', () =>
    Effect.gen(function* () {
      expect(
        yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
          withWindowsResolution({
            resolvedCommand: `${NPM_DIR}\\claude.CMD`,
            existingFiles: [NPM_PACKAGE_EXE],
          }),
        ),
      ).toBe(NPM_PACKAGE_EXE);
    }),
  );

  it.effect('falls back to cli.js when the package ships no native binary', () =>
    Effect.gen(function* () {
      expect(
        yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
          withWindowsResolution({
            resolvedCommand: NPM_SHIM,
            existingFiles: [NPM_PACKAGE_CLI],
          }),
        ),
      ).toBe(NPM_PACKAGE_CLI);
    }),
  );

  it.effect('returns the configured path when a shim has no known package entry', () =>
    Effect.gen(function* () {
      expect(
        yield* resolveClaudeSdkExecutablePath('claude', {}).pipe(
          withWindowsResolution({ resolvedCommand: NPM_SHIM }),
        ),
      ).toBe('claude');
    }),
  );
});

describe('claudeProgramReader', () => {
  /** An install as the Claude installer lays it out: one file per version and a link. */
  const makeInstall = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'claude-program-' });
    const bin = NodePath.join(root, 'bin');
    const link = NodePath.join(bin, 'claude');
    const version = (name: string) => {
      const file = NodePath.join(root, 'versions', name);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
      return file;
    };
    NodeFS.mkdirSync(bin);
    NodeFS.symlinkSync(version('1.0.0'), link);
    return {
      bin,
      update: () => {
        NodeFS.unlinkSync(link);
        NodeFS.symlinkSync(version('1.0.1'), link);
      },
    };
  });

  it.effect('follows a bare command name through PATH', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bin, update } = yield* makeInstall;
        const readProgram = yield* claudeProgramReader('claude', { PATH: bin });
        const startedFrom = yield* readProgram;
        expect(startedFrom).toBeDefined();
        expect(claudeProgramWasReplaced(startedFrom, yield* readProgram)).toBe(false);
        update();
        expect(claudeProgramWasReplaced(startedFrom, yield* readProgram)).toBe(true);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe('claudeExecutableIsMissing', () => {
  const makeBin = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bin = yield* fileSystem.makeTempDirectoryScoped({ prefix: 'claude-missing-' });
    const claude = NodePath.join(bin, 'claude');
    NodeFS.writeFileSync(claude, '#!/bin/sh\n', { mode: 0o755 });
    return { bin, claude };
  });

  it.effect("finds the person's own claude on the PATH or at its path, and nothing else", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bin, claude } = yield* makeBin;
        expect(yield* claudeExecutableIsMissing(CLAUDE_DEFAULT_BINARY, { PATH: bin })).toBe(false);
        expect(yield* claudeExecutableIsMissing(claude, { PATH: '' })).toBe(false);
        expect(
          yield* claudeExecutableIsMissing(CLAUDE_DEFAULT_BINARY, { PATH: '/nonexistent' }),
        ).toBe(true);
        expect(yield* claudeExecutableIsMissing(NodePath.join(bin, 'nope'), { PATH: bin })).toBe(
          true,
        );
        // A file that cannot be run is no executable either.
        NodeFS.chmodSync(claude, 0o644);
        expect(yield* claudeExecutableIsMissing(claude, { PATH: '' })).toBe(true);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, 'darwin'),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect('counts a script entry the SDK runs through node as present when it is a file', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { bin } = yield* makeBin;
        // npm's Claude Code entry is no executable and has no PATHEXT extension.
        const cli = NodePath.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
        NodeFS.mkdirSync(NodePath.dirname(cli), { recursive: true });
        NodeFS.writeFileSync(cli, '#!/usr/bin/env node\n', { mode: 0o644 });
        for (const platform of ['darwin', 'win32'] as const) {
          const missing = (binaryPath: string, cwd?: string) =>
            claudeExecutableIsMissing(binaryPath, { PATH: '', PATHEXT: '.EXE;.CMD' }, cwd).pipe(
              Effect.provideService(HostProcess.Platform, platform),
            );
          expect(yield* missing(cli)).toBe(false);
          // A relative entry is read from the session's folder, as node is started there.
          expect(
            yield* missing(
              NodePath.join('node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
              bin,
            ),
          ).toBe(false);
          expect(yield* missing(NodePath.join(bin, 'gone', 'cli.js'))).toBe(true);
          expect(yield* missing(NodePath.join(bin, 'node_modules'), bin)).toBe(true);
          expect(yield* missing(NodePath.join(bin, 'claude.mjs'))).toBe(true);
        }
        expect(isClaudeScriptEntry(cli)).toBe(true);
        expect(isClaudeScriptEntry(NodePath.join(bin, 'claude'))).toBe(false);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it('says in words that Claude Code is not installed, and what to do', () => {
    expect(new ClaudeCodeNotFoundError({ binaryPath: 'claude', cause: null }).message).toBe(
      "Claude Code is not installed on the PATH (no `claude` there). Install Claude Code, or set this harness's binary path to your `claude`, then send the message again.",
    );
    expect(
      new ClaudeCodeNotFoundError({ binaryPath: '/opt/sprocket/bin/claude', cause: null }).message,
    ).toBe(
      "Claude Code is not installed at /opt/sprocket/bin/claude. Install Claude Code, or set this harness's binary path to your `claude`, then send the message again.",
    );
  });
});
