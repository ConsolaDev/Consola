import { describe, expect, it } from 'vite-plus/test';
import { ProviderInstanceId } from '@consola/conversation';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL } from '@consola/harness-claude/server';
import * as ProviderAdapter from '@consola/harness-core/server/ProviderAdapter';
import { BUNDLED_MODEL_MANIFEST } from '@consola/orchestration/provider/ModelManifest.ts';
import {
  DRIVER_KIND_BY_HARNESS,
  defaultModelSelection,
  HOST_DRIVERS,
  HOST_MANIFEST_CHECKS,
  HOST_SETTINGS_FORMS,
  HOST_TURN_FAILURES,
  hostDriverFor,
  titleModelSelection,
} from './drivers.ts';

describe('HOST_DRIVERS', () => {
  it("lists t3's drivers for the six harnesses, in t3's order", () => {
    expect(HOST_DRIVERS.map((driver) => driver.driverKind)).toEqual([
      'codex',
      'claudeAgent',
      'antigravity',
      'opencode',
      'pi',
      'acpRegistry',
    ]);
  });

  it('never includes Cursor', () => {
    expect(HOST_DRIVERS.map((driver) => driver.driverKind)).not.toContain('cursor');
  });

  it('has a driver for every harness a session can name', () => {
    const kinds = HOST_DRIVERS.map((driver) => driver.driverKind);
    for (const kind of Object.values(DRIVER_KIND_BY_HARNESS)) expect(kinds).toContain(kind);
  });
});

describe('defaultModelSelection', () => {
  it("picks t3's default model on the harness's default instance", () => {
    expect(defaultModelSelection('claude')).toEqual({
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
    });
    expect(defaultModelSelection('pi')).toEqual({ instanceId: 'pi', model: 'default' });
  });
});

describe('hostDriverFor', () => {
  it("is the one guarded driver of the session's harness", () => {
    for (const [harness, kind] of Object.entries(DRIVER_KIND_BY_HARNESS)) {
      const driver = hostDriverFor(harness as SessionSpec['harness']);
      expect(driver.driverKind).toBe(kind);
      expect(HOST_DRIVERS).toContain(driver);
    }
  });
});

describe('titleModelSelection', () => {
  const spec = (
    harness: SessionSpec['harness'],
    modelSelection?: SessionSpec['modelSelection'],
  ) => ({
    sessionId: 'session-sprocket',
    harness,
    cwd: '/tmp/sprocket',
    ...(modelSelection === undefined ? {} : { modelSelection }),
  });

  it("titles on the session's provider, with t3's text model for its driver", () => {
    expect(titleModelSelection(spec('claude'))).toEqual({
      instanceId: 'claudeAgent',
      model: 'claude-haiku-5-5',
    });
    expect(titleModelSelection(spec('codex'))).toEqual({
      instanceId: 'codex',
      model: 'gpt-6-luna',
    });
    // No text model of its own: t3 falls back to the driver's default model.
    expect(titleModelSelection(spec('pi'))).toEqual({ instanceId: 'pi', model: 'default' });
  });

  it("uses the session's own instance", () => {
    expect(
      titleModelSelection(
        spec('claude', {
          instanceId: ProviderInstanceId.make('claude-sprocket'),
          model: 'claude-opus-5-5',
        }),
      ),
    ).toEqual({ instanceId: 'claude-sprocket', model: 'claude-haiku-5-5' });
  });
});

// The orchestration names no harness (42.14), so what it knew of t3's built-in ones the host hands
// it, for the harnesses it registers.
describe('what the host hands the orchestration of its harnesses', () => {
  it('a settings form for every driver it registers, and for no other', () => {
    expect(HOST_SETTINGS_FORMS.map((form) => form.driverKind)).toEqual(
      HOST_DRIVERS.map((driver) => driver.driverKind),
    );
  });

  it("OpenCode's server password goes only to the address it was saved for", () => {
    expect(
      HOST_SETTINGS_FORMS.find((form) => form.driverKind === 'opencode')?.secretDestination,
    ).toEqual(['serverPassword', 'serverUrl']);
  });

  it("the bundled model manifest keeps every harness's own rules", () => {
    for (const rule of HOST_MANIFEST_CHECKS) {
      expect(rule.check(BUNDLED_MODEL_MANIFEST), rule.expected).toBe(true);
    }
  });

  it("knows Claude's refusals before a prompt, Codex's unanswered requests and an ACP reload", () => {
    const tagged = (_tag: string) => ({ _tag });
    expect(HOST_TURN_FAILURES.refusedBeforePrompt(tagged('ClaudeSettingsLaunchArgError'))).toBe(
      true,
    );
    const queryEnded = (detail: string) =>
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: DRIVER_KIND_BY_HARNESS.claude,
        detail,
      });
    expect(
      HOST_TURN_FAILURES.refusedBeforePrompt(queryEnded(CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL)),
    ).toBe(true);
    expect(HOST_TURN_FAILURES.refusedBeforePrompt(queryEnded('Another protocol failure.'))).toBe(
      false,
    );
    expect(HOST_TURN_FAILURES.refusedBeforePrompt(tagged('SomethingElse'))).toBe(false);
    expect(HOST_TURN_FAILURES.outcomeUnknown(tagged('CodexAppServerUnresponsiveError'))).toBe(true);
    expect(HOST_TURN_FAILURES.outcomeUnknown(tagged('ClaudeSettingsLaunchArgError'))).toBe(false);
    expect(HOST_TURN_FAILURES.nativeSessionLoadFailed(tagged('ClaudeSettingsLaunchArgError'))).toBe(
      false,
    );
    expect(HOST_TURN_FAILURES.failureCode('nothing a harness knows')).toBeUndefined();
  });
});
