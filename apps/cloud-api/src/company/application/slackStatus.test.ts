import { describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { InstalledSlackApp } from '../domain/slackEvents.js';
import type { Bot } from './slackBot.js';
import {
  markAnswered,
  PROCESSING_AGAIN_SECONDS,
  showStatus,
  slackStatusMemory,
} from './slackStatus.js';

const app = (scopes: string[] | null): InstalledSlackApp =>
  ({
    workspaceId: 'sprocket',
    factoryId: 'factory-1',
    install: { appId: 'A0SPROCKET', scopes },
  }) as unknown as InstalledSlackApp;

/** A bot that records what it was asked, and answers `status` to every status call. */
function recordingBot(status: Awaited<ReturnType<Bot['setStatus']>> = 'set') {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const bot = {
    setStatus: async (asked: Record<string, unknown>) => {
      calls.push(['setStatus', asked]);
      return status;
    },
    react: async (asked: Record<string, unknown>) => {
      calls.push(['react', asked]);
      return true;
    },
    unreact: async (asked: Record<string, unknown>) => {
      calls.push(['unreact', asked]);
      return true;
    },
  } as unknown as Bot;
  return { bot, calls };
}

const place = (sessionId: string) => ({ sessionId, channel: 'C0CATALOG', threadTs: '1.000100' });

describe('showStatus', () => {
  it('asks Slack only for an app granted `assistant:write`', async () => {
    const { bot, calls } = recordingBot();
    const ports = {
      clock: { nowSeconds: () => 0 },
      statusMemory: slackStatusMemory(),
      log: memoryLog().log,
    };
    await showStatus(ports, app(['chat:write']), bot, place('s1'), 'processing');
    await showStatus(ports, app(null), bot, place('s1'), 'processing');
    expect(calls).toEqual([]);
    await showStatus(ports, app(['assistant:write']), bot, place('s1'), 'processing', {
      title: 'price it',
    });
    expect(calls).toEqual([
      [
        'setStatus',
        { channel: 'C0CATALOG', threadTs: '1.000100', status: 'processing', title: 'price it' },
      ],
    ]);
  });

  it('shows processing again past the half hour, or when it is fresh', async () => {
    let now = 0;
    const { bot, calls } = recordingBot();
    const ports = {
      clock: { nowSeconds: () => now },
      statusMemory: slackStatusMemory(),
      log: memoryLog().log,
    };
    const agent = app(['assistant:write']);
    await showStatus(ports, agent, bot, place('s1'), 'processing');
    now = PROCESSING_AGAIN_SECONDS - 1;
    await showStatus(ports, agent, bot, place('s1'), 'processing');
    await showStatus(ports, agent, bot, place('s1'), 'processing', { fresh: true });
    now = PROCESSING_AGAIN_SECONDS * 3;
    await showStatus(ports, agent, bot, place('s1'), 'processing');
    expect(calls).toHaveLength(3);
  });

  it('remembers a bounded number of sessions', async () => {
    const { bot } = recordingBot();
    const memory = slackStatusMemory();
    const ports = { clock: { nowSeconds: () => 0 }, statusMemory: memory, log: memoryLog().log };
    for (let index = 0; index < 1100; index += 1) {
      await showStatus(ports, app(['assistant:write']), bot, place(`s${index}`), 'processing');
    }
    expect(memory.processingAt.size).toBe(1000);
    expect(memory.processingAt.has('s0')).toBe(false);
    expect(memory.processingAt.has('s1099')).toBe(true);
  });

  it('never throws, and never stops asking for an app Slack did not answer', async () => {
    const { bot, calls } = recordingBot({ code: 'unavailable' });
    const lines = memoryLog();
    const ports = {
      clock: { nowSeconds: () => 0 },
      statusMemory: slackStatusMemory(),
      log: lines.log,
    };
    await showStatus(ports, app(['assistant:write']), bot, place('s1'), 'active');
    await showStatus(ports, app(['assistant:write']), bot, place('s1'), 'active');
    expect(calls).toHaveLength(2);
    expect(lines.messages()).toEqual([]);
  });
});

describe('markAnswered', () => {
  it('takes 👀 off each message the turn took, then marks it done or stopped', async () => {
    const { bot, calls } = recordingBot();
    await markAnswered(bot, 'C0CATALOG', ['1.1', '2.2'], 'done');
    await markAnswered(bot, 'C0CATALOG', ['3.3'], 'stopped');
    expect(calls.map(([method, asked]) => [method, asked.ts, asked.name])).toEqual([
      ['unreact', '1.1', 'eyes'],
      ['react', '1.1', 'white_check_mark'],
      ['unreact', '2.2', 'eyes'],
      ['react', '2.2', 'white_check_mark'],
      ['unreact', '3.3', 'eyes'],
      ['react', '3.3', 'x'],
    ]);
  });
});
