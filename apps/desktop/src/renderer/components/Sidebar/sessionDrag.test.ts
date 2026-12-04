import { describe, expect, it } from 'vitest';
import type { DragEvent } from 'react';
import {
  droppedSnoozedSessionId,
  isSnoozedSessionDrag,
  startSessionDrag,
  SNOOZED_SESSION_DRAG_TYPE,
} from './sessionDrag';

/** A dataTransfer that records what a dragstart put on it. */
function fakeDragStart() {
  const data = new Map<string, string>();
  const event = {
    dataTransfer: {
      effectAllowed: 'none',
      setData: (type: string, value: string) => {
        // Chromium lower-cases custom type names; the fake does too.
        data.set(type.toLowerCase(), value);
      },
    },
  } as unknown as DragEvent;
  return { event, data };
}

/** A dragover, where only the type names are readable. */
function fakeDragOver(types: string[]): DragEvent {
  return {
    dataTransfer: { types: types.map((type) => type.toLowerCase()) },
  } as unknown as DragEvent;
}

describe('startSessionDrag', () => {
  it('carries the session id as the payload and allows a move', () => {
    const { event, data } = fakeDragStart();

    startSessionDrag(event, { id: 's1' });

    expect(data.get(SNOOZED_SESSION_DRAG_TYPE)).toBe('s1');
    expect(event.dataTransfer.effectAllowed).toBe('move');
  });

  it('puts nothing else on the transfer: buckets are derived, so there is no place to name', () => {
    const { event, data } = fakeDragStart();

    startSessionDrag(event, { id: 's1' });

    expect([...data.keys()]).toEqual([SNOOZED_SESSION_DRAG_TYPE]);
  });
});

describe('isSnoozedSessionDrag', () => {
  it('accepts a snoozed row and refuses anything else, files included', () => {
    expect(isSnoozedSessionDrag(fakeDragOver([SNOOZED_SESSION_DRAG_TYPE]))).toBe(true);
    expect(isSnoozedSessionDrag(fakeDragOver(['Files']))).toBe(false);
  });
});

describe('droppedSnoozedSessionId', () => {
  it('reads the payload the drop carried', () => {
    const event = {
      dataTransfer: {
        getData: (type: string) => (type === SNOOZED_SESSION_DRAG_TYPE ? 's1' : ''),
      },
    } as unknown as DragEvent;
    expect(droppedSnoozedSessionId(event)).toBe('s1');
  });

  it('is null when the drop carried nothing usable', () => {
    const event = { dataTransfer: { getData: () => '' } } as unknown as DragEvent;
    expect(droppedSnoozedSessionId(event)).toBeNull();
  });
});
