import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';
import { savedAppOf, savedDocumentText } from './appDocuments.ts';
import { APP_DOCUMENTS_SEGMENT, appDocumentOfPath, MACHINE_SESSIONS_PATH } from './requests.ts';

type Items = OrchestrationV2ThreadProjection['turnItems'];

const ATTACHMENT = 'session-sprocket-8d7c6b5a-4f3e-4d2c-9b1a-0f9e8d7c6b5a-html';

/** A tool row as the host stores it: the app's reference beside the tool's own result. */
const appRow = (attachmentId: string, toolName = 'mcp__sprocket__show_dashboard') => ({
  type: 'dynamic_tool',
  toolName,
  output: {
    t3McpApp: {
      attachmentId,
      server: 'sprocket',
      tool: 'show_dashboard',
      resourceUri: 'ui://sprocket/dashboard',
      csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
    },
    result: { content: [{ type: 'text', text: 'The dashboard' }] },
  },
});

const items = (...rows: readonly unknown[]) => rows as unknown as Items;

describe('the app document a path names', () => {
  const path = (sessionId: string, attachmentId: string) =>
    `${MACHINE_SESSIONS_PATH}/${sessionId}/${APP_DOCUMENTS_SEGMENT}/${attachmentId}`;

  it('is a session id and an attachment id, under the sessions path', () => {
    expect(appDocumentOfPath(path('session-sprocket', ATTACHMENT))).toEqual({
      sessionId: 'session-sprocket',
      attachmentId: ATTACHMENT,
    });
  });

  it('is none for any other path', () => {
    for (const other of [
      MACHINE_SESSIONS_PATH,
      `${MACHINE_SESSIONS_PATH}/session-sprocket`,
      `${MACHINE_SESSIONS_PATH}/session-sprocket/${APP_DOCUMENTS_SEGMENT}`,
      `${MACHINE_SESSIONS_PATH}/session-sprocket/${APP_DOCUMENTS_SEGMENT}/`,
      `${MACHINE_SESSIONS_PATH}/session-sprocket/documents/${ATTACHMENT}`,
      `${path('session-sprocket', ATTACHMENT)}/more`,
      path('session-sprocket', '..'),
      path('session-sprocket', '%2e%2e'),
      path('session-sprocket', 'a.html'),
      path('..', ATTACHMENT),
      `/machine/other/session-sprocket/${APP_DOCUMENTS_SEGMENT}/${ATTACHMENT}`,
    ]) {
      expect(appDocumentOfPath(other)).toBeNull();
    }
  });
});

describe('the app a session saved a document for', () => {
  it('is the one a tool row of its thread names, with the policy its tool declared', () => {
    const app = savedAppOf(
      items({ type: 'user_message', text: 'Show the dashboard' }, appRow(ATTACHMENT)),
      ATTACHMENT,
    );
    expect(app).toMatchObject({
      attachmentId: ATTACHMENT,
      server: 'sprocket',
      csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
    });
  });

  it('is none for a document no tool row of the thread names', () => {
    expect(savedAppOf(items(appRow(ATTACHMENT)), `${ATTACHMENT}-other`)).toBeUndefined();
    expect(savedAppOf(items(), ATTACHMENT)).toBeUndefined();
  });

  it("is none for a row whose tool is not the app's own", () => {
    expect(savedAppOf(items(appRow(ATTACHMENT, 'mcp__other__tool')), ATTACHMENT)).toBeUndefined();
  });
});

describe("a saved document's text", () => {
  it('is its UTF-8, a byte order mark kept', () => {
    const html = '﻿<!doctype html><p>Sprocket ✓</p>';
    expect(savedDocumentText(new TextEncoder().encode(html))).toBe(html);
  });

  it('is none for bytes that are not UTF-8', () => {
    expect(savedDocumentText(new Uint8Array([0x3c, 0xff, 0xfe, 0x3e]))).toBeUndefined();
  });
});
