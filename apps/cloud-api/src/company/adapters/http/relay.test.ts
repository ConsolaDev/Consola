import { describe, expect, it } from 'vitest';
import { describeFailure } from './relay.js';

describe('describeFailure', () => {
  it('names the class and the SQLSTATE of a failure, never its message', () => {
    const driver = Object.assign(new Error('params: sprocket-token-123'), { code: '57014' });
    const wrapped = new Error('Failed query: select ... params: sprocket-token-123', {
      cause: driver,
    });
    expect(describeFailure(wrapped)).toBe('Error, SQLSTATE 57014');
    expect(describeFailure(new TypeError('secret'))).toBe('TypeError');
    expect(describeFailure(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe('Error');
    expect(describeFailure('secret')).toBe('a thrown value that is no Error');
  });
});
