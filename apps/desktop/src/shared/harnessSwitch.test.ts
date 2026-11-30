import { describe, expect, it } from 'vitest';
import { offersHarnessSwitch } from './harnessSwitch';

describe('offersHarnessSwitch', () => {
  it('is offered to an interactive session in a terminal', () => {
    expect(offersHarnessSwitch({ kind: 'interactive' })).toBe(true);
  });

  it('is not offered to a conductor, which stays on its harness', () => {
    expect(offersHarnessSwitch({ kind: 'conductor' })).toBe(false);
  });

  it('is not offered to a conversation on the machine host, which has no terminal to move', () => {
    expect(offersHarnessSwitch({ kind: 'interactive', onMachineHost: true })).toBe(false);
  });
});
