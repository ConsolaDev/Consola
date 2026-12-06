import { describe, expect, it } from 'vite-plus/test';
import {
  claimsHostId,
  decideCommand,
  decideQueuedRun,
  decideRuntimeModeChange,
  decideSideChatDelete,
  decideSideChatFork,
  MACHINE_HOST_COMMANDS,
  hostRefusalWords,
  NO_LONGER_QUEUED,
  TURN_TAKES_NO_MESSAGE,
  waitsOnPerson,
  USAGE_LIMIT_HOLDS_QUEUE,
  HOST_ID_PREFIX,
  hostCommandId,
  hostMessageId,
  OFFERED_COMMANDS,
  otherInstanceNamed,
  SIDE_CHAT_COMMANDS,
} from './commandPolicy.ts';

describe('decideCommand', () => {
  it('runs a command the host offers', () => {
    expect(decideCommand('message.dispatch')).toBe('run');
  });

  it.each([
    'queue.resume',
    'queued-run.start',
    'queued-run.cancel',
    'queued-message.promote-to-steer',
  ])('runs %s, the queue behind a turn', (type) => {
    expect(decideCommand(type)).toBe('run');
  });

  it.each(['thread.fork', 'checkpoint.rollback', 'queued-run.edit', 'queued-run.reorder'])(
    'does not offer %s',
    (type) => {
      expect(decideCommand(type)).toBe('not-offered');
    },
  );

  it('offers exactly the eight commands of one session', () => {
    expect([...OFFERED_COMMANDS].sort()).toEqual([
      'message.dispatch',
      'queue.resume',
      'queued-message.promote-to-steer',
      'queued-run.cancel',
      'queued-run.start',
      'run.interrupt',
      'runtime-request.respond',
      'thread.model-selection.set',
    ]);
  });

  it('does not offer a change of the access mode on the session host, a cloud session or an agent run', () => {
    expect(decideCommand('thread.runtime-mode.set')).toBe('not-offered');
    expect(decideCommand('thread.runtime-mode.set', OFFERED_COMMANDS)).toBe('not-offered');
  });

  it('offers the machine host the session’s commands and the person’s change of the access mode, nothing more', () => {
    expect(decideCommand('thread.runtime-mode.set', MACHINE_HOST_COMMANDS)).toBe('run');
    expect([...MACHINE_HOST_COMMANDS].sort()).toEqual(
      [...OFFERED_COMMANDS, 'thread.runtime-mode.set'].sort(),
    );
    expect(decideCommand('thread.interaction-mode.set', MACHINE_HOST_COMMANDS)).toBe('not-offered');
    expect(decideCommand('thread.fork', MACHINE_HOST_COMMANDS)).toBe('not-offered');
  });
});

describe('decideRuntimeModeChange', () => {
  it('changes the mode between turns, whatever the harness', () => {
    expect(decideRuntimeModeChange({ turnActive: false, endsSession: true })).toBe('run');
    expect(decideRuntimeModeChange({ turnActive: false, endsSession: false })).toBe('run');
  });

  it('changes it during a turn where the harness changes it in place (Codex)', () => {
    expect(decideRuntimeModeChange({ turnActive: true, endsSession: false })).toBe('run');
  });

  it('waits for the turn where the change would end the session it runs in (Claude)', () => {
    expect(decideRuntimeModeChange({ turnActive: true, endsSession: true })).toBe('would-end-turn');
  });
});

describe('otherInstanceNamed', () => {
  const base = { commandId: 'command-1', threadId: 'session-sprocket' };

  it('lets a command name the thread’s own instance, or none, and another model on it', () => {
    expect(otherInstanceNamed({ ...base, type: 'run.interrupt' }, 'nofolder-personal')).toBeNull();
    expect(
      otherInstanceNamed(
        { ...base, type: 'message.dispatch', modelSelection: undefined },
        'nofolder-personal',
      ),
    ).toBeNull();
    expect(
      otherInstanceNamed(
        {
          ...base,
          type: 'thread.model-selection.set',
          modelSelection: { instanceId: 'nofolder-personal', model: 'claude-sonnet-4-6' },
        },
        'nofolder-personal',
      ),
    ).toBeNull();
  });

  it.each(['message.dispatch', 'thread.model-selection.set'])(
    'names the other instance a %s’s model selection moves the thread to',
    (type) => {
      expect(
        otherInstanceNamed(
          { ...base, type, modelSelection: { instanceId: 'harness-personal', model: 'opus' } },
          'nofolder-personal',
        ),
      ).toBe('harness-personal');
    },
  );

  it('names a provider instance a command carries, and a selection it cannot read', () => {
    expect(
      otherInstanceNamed(
        { ...base, type: 'provider.switch', providerInstanceId: 'harness-personal' },
        'nofolder-personal',
      ),
    ).toBe('harness-personal');
    expect(
      otherInstanceNamed({ ...base, type: 'message.dispatch', modelSelection: null }, 'own'),
    ).toBe('null');
  });
});

describe('decideQueuedRun', () => {
  const persons = {
    messageId: '3b7c9a52-8d0e-4f3a-9b1c-2e6d7f8a9b0c',
    delegatedCompletion: false,
    notification: false,
  };

  it('lets a client remove or start a person’s queued message', () => {
    expect(decideQueuedRun(persons)).toBe('run');
  });

  it.each([
    [
      'an agent run’s report of a dispatched agent',
      { ...persons, messageId: hostMessageId('session-sprocket-run', 'report:run-1') },
    ],
    [
      'a person’s follow-up the host fenced',
      { ...persons, messageId: hostMessageId('session-sprocket-run', 'follow-up:slack:Ev1:ab12') },
    ],
    ['a subagent’s report', { ...persons, delegatedCompletion: true }],
    ['a provider’s notification', { ...persons, notification: true }],
  ])('refuses %s', (_, message) => {
    expect(decideQueuedRun(message)).toBe('not-the-persons');
  });
});

describe('waitsOnPerson', () => {
  const request = (status: string, type: string) => ({ status, responseCapability: { type } });
  it('is a request the provider holds open, not one a message answers', () => {
    expect(waitsOnPerson([request('pending', 'live')])).toBe(true);
    expect(waitsOnPerson([request('resolved', 'live')])).toBe(false);
    expect(waitsOnPerson([request('pending', 'message')])).toBe(false);
    expect(waitsOnPerson([])).toBe(false);
  });
});

describe('hostRefusalWords', () => {
  it('words t3’s refusals that name a control Consola does not offer, or a run’s id', () => {
    expect(hostRefusalWords('Continue the limited thread before resuming its queue.')).toBe(
      USAGE_LIMIT_HOLDS_QUEUE,
    );
    expect(hostRefusalWords('Run run:thread:session-sprocket:ordinal:2 is not queued.')).toBe(
      NO_LONGER_QUEUED,
    );
  });

  it.each([
    'Target run run:thread:session-sprocket:ordinal:1 was not found.',
    'Target run run:thread:session-sprocket:ordinal:1 is completed and cannot be steered.',
    'Target run run:thread:session-sprocket:ordinal:1 is stopping and cannot be steered.',
    'Wait for context compaction to finish before steering the thread.',
    'claudeAgent cannot redirect an active run. Stop it first, then send the message.',
    'No running provider turn found for active run run:thread:session-sprocket:ordinal:1.',
    'Provider session provider-session-1 is not active.',
    'Provider thread provider-thread-1 has no active provider session for steering.',
  ])('words a turn that takes no message without naming its ids: %s', (words) => {
    expect(hostRefusalWords(words)).toBe(TURN_TAKES_NO_MESSAGE);
  });

  it('says a message that left the queue before it was sent is no longer queued', () => {
    expect(
      hostRefusalWords('Queued run run:thread:session-sprocket:ordinal:2 is not queued.'),
    ).toBe(NO_LONGER_QUEUED);
  });

  it('keeps every other refusal in t3’s words', () => {
    const orchestrationWords =
      'A queued user message can only be sent now while the thread is stopped.';
    expect(hostRefusalWords(orchestrationWords)).toBe(orchestrationWords);
  });
});

describe('claimsHostId', () => {
  it('makes the host’s own ids under its prefix', () => {
    expect(hostCommandId('session-sprocket-run', 'agent-run-prompt')).toBe(
      'consola-host:command:session-sprocket-run:agent-run-prompt',
    );
    expect(hostMessageId('session-sprocket-run', 'report:run-1')).toBe(
      'consola-host:message:session-sprocket-run:report:run-1',
    );
  });

  it.each([
    [
      'the prompt’s command id',
      { commandId: hostCommandId('session-sprocket-run', 'agent-run-prompt') },
    ],
    [
      'a report’s command id',
      { commandId: hostCommandId('session-sprocket-run', 'report:run-1'), messageId: 'm-1' },
    ],
    [
      'a follow-up’s command id',
      { commandId: hostCommandId('session-sprocket-run', 'follow-up:slack:Ev1:ab12') },
    ],
    [
      'a dispatched agent’s brief',
      { commandId: hostCommandId('session-sprocket-run-review-1', 'brief') },
    ],
    [
      'a message id of the host’s, under a command id of the client’s',
      {
        commandId: 'c4a1f0e2',
        messageId: hostMessageId('session-sprocket-run', 'agent-run-prompt'),
      },
    ],
    ['the bare prefix', { commandId: HOST_ID_PREFIX }],
  ])('claims %s', (_, command) => {
    expect(claimsHostId(command)).toBe(true);
  });

  it.each([
    [
      't3’s client’s ids',
      {
        commandId: '3b7c9a52-8d0e-4f3a-9b1c-2e6d7f8a9b0c',
        messageId: '3b7c9a52-8d0e-4f3a-9b1c-2e6d7f8a9b0c',
      },
    ],
    [
      'a test’s own ids',
      { commandId: 'command:session-sprocket:message-1', messageId: 'message:session-sprocket:1' },
    ],
    ['no message id', { commandId: 'command:session-sprocket:interrupt-1' }],
  ])('leaves %s alone', (_, command) => {
    expect(claimsHostId(command)).toBe(false);
  });
});

describe('side chats', () => {
  const fork = {
    sourceThreadId: 'session-sprocket',
    targetThreadId: 'session-sprocket-side-1',
    sourcePoint: { type: 'latest_stable' },
    sideChat: true,
  };

  it('offers a fork and a delete only beside a program’s list, never in it', () => {
    expect([...SIDE_CHAT_COMMANDS]).toEqual(['thread.fork', 'thread.delete']);
    for (const type of SIDE_CHAT_COMMANDS) {
      expect(OFFERED_COMMANDS.has(type)).toBe(false);
      expect(MACHINE_HOST_COMMANDS.has(type)).toBe(false);
    }
  });

  it('starts a side chat of the session’s own thread at its last settled point', () => {
    expect(decideSideChatFork(fork, 'session-sprocket')).toBe('run');
  });

  it.each([
    ['a plain fork', { ...fork, sideChat: false }],
    ['a fork with no side chat named', { ...fork, sideChat: undefined }],
    ['another session’s thread', { ...fork, sourceThreadId: 'session-other' }],
    ['a run’s point', { ...fork, sourcePoint: { type: 'run' } }],
    ['a checkpoint', { ...fork, sourcePoint: { type: 'checkpoint' } }],
    ['a target under the host’s prefix', { ...fork, targetThreadId: `${HOST_ID_PREFIX}thread:x` }],
  ])('refuses %s, in words', (_, command) => {
    const decision = decideSideChatFork(command, 'session-sprocket');
    expect(decision).not.toBe('run');
    expect(decision.length).toBeGreaterThan(0);
  });

  it('deletes only what holds no message yet', () => {
    expect(decideSideChatDelete({ onlyIfUnused: true })).toBe('run');
    expect(decideSideChatDelete({ onlyIfUnused: false })).not.toBe('run');
    expect(decideSideChatDelete({})).not.toBe('run');
  });
});
