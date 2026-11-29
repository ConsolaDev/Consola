import { describe, expect, it } from 'vitest';
import { onRemoved, reportRemoved } from './removal';
import { callerRefusalOf, workspaceCalls } from './workspaceCalls';

describe('removal reports', () => {
  it('tells a listener until it stops', () => {
    const seen: string[] = [];
    const stop = onRemoved((id) => seen.push(id));
    reportRemoved('w1');
    stop();
    reportRemoved('w2');
    expect(seen).toEqual(['w1']);
  });

  it('is told by a call a removed member makes, which still reads as switched', async () => {
    const seen: string[] = [];
    const stop = onRemoved((id) => seen.push(id));
    const onWorkspace = workspaceCalls();
    const answer = await onWorkspace('w9', async () => ({
      error: { error: 'not_a_member' },
      response: new Response(null, { status: 403 }),
    }));
    stop();
    expect(answer).toEqual({ kind: 'switched' });
    expect(seen).toEqual(['w9']);
    expect(
      callerRefusalOf({
        error: { error: 'not_a_member' },
        response: new Response(null, { status: 403 }),
      }),
    ).toEqual({ kind: 'switched' });
  });

  it('is not told by a switched session', async () => {
    const seen: string[] = [];
    const stop = onRemoved((id) => seen.push(id));
    const onWorkspace = workspaceCalls();
    for (const code of ['workspace_switched', 'no_active_workspace']) {
      const answer = await onWorkspace('w9', async () => ({
        error: { error: code },
        response: new Response(null, { status: 409 }),
      }));
      expect(answer).toEqual({ kind: 'switched' });
    }
    stop();
    expect(seen).toEqual([]);
  });
});
