import type { Harness } from '@consola/runner-protocol';

/**
 * A workspace's model keys: the API key a workspace's runners use for a harness's model provider,
 * one per harness, so its sessions bill the workspace and not a person. The design is "Cloud ·
 * Design: Shared runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 * The rules here do no I/O; the key is sealed by an adapter before anything keeps it.
 */

/** The shortest and the longest key kept, in characters. */
export const MODEL_KEY_MIN = 8;
export const MODEL_KEY_MAX = 512;

/** What a key's sealed text is bound to, so a text copied to another row, or harness, opens to nothing. */
export function modelKeyBinding(workspaceId: string, harness: Harness): string {
  return `${workspaceId}|model-key|${harness}`;
}

export type ModelKeyProblem = 'empty' | 'too_short' | 'too_long' | 'not_text';

/** Visible ASCII, no space: what every provider's keys are made of. */
const VISIBLE_ASCII = /^[\x21-\x7e]*$/;

/** The key as entered, trimmed: visible ASCII with no space, `MODEL_KEY_MIN` to `MODEL_KEY_MAX` long. */
export function checkModelKey(
  text: unknown,
): { ok: true; key: string } | { ok: false; problem: ModelKeyProblem } {
  if (typeof text !== 'string') return { ok: false, problem: 'not_text' };
  const key = text.trim();
  if (key === '') return { ok: false, problem: 'empty' };
  if (!VISIBLE_ASCII.test(key)) return { ok: false, problem: 'not_text' };
  if (key.length < MODEL_KEY_MIN) return { ok: false, problem: 'too_short' };
  if (key.length > MODEL_KEY_MAX) return { ok: false, problem: 'too_long' };
  return { ok: true, key };
}

/** Whether a harness's key is kept, and opens (`set`), is not kept, or no longer opens (`needs_entering`). */
export type ModelKeyState = 'set' | 'not_set' | 'needs_entering';

/** What a page may know of a key: never the key, nor its sealed text. */
export type ModelKeyView = { harness: Harness; state: ModelKeyState; setAt: number | null };
