import { describe, expect, it } from 'vitest';
import { domainMayJoin, joinRefusal } from './joinRule.js';

const dana = { email: 'dana@sprocket.test', emailVerified: true };

describe('joinRefusal', () => {
  it('lets any verified address join when no domain is listed', () => {
    expect(joinRefusal(dana, null)).toBeNull();
    expect(joinRefusal({ ...dana, email: 'dana@example.test' }, null)).toBeNull();
  });

  it('turns an unverified address away, at any domain', () => {
    expect(joinRefusal({ ...dana, emailVerified: false }, null)).toBe('email_not_verified');
    expect(joinRefusal({ ...dana, emailVerified: false }, ['sprocket.test'])).toBe(
      'email_not_verified',
    );
  });

  it('lets in only the listed domains during early access', () => {
    const allowed = ['sprocket.test', 'cogwheel.test'];
    expect(joinRefusal(dana, allowed)).toBeNull();
    expect(joinRefusal({ ...dana, email: 'lee@cogwheel.test' }, allowed)).toBeNull();
    expect(joinRefusal({ ...dana, email: 'sam@example.test' }, allowed)).toBe('early_access_only');
  });
});

describe('domainMayJoin', () => {
  it('reads the domain whatever its case', () => {
    expect(domainMayJoin('Dana@Sprocket.TEST', ['sprocket.test'])).toBe(true);
  });

  it('matches a domain exactly, never a subdomain or a look-alike', () => {
    const allowed = ['sprocket.test'];
    expect(domainMayJoin('dana@eu.sprocket.test', allowed)).toBe(false);
    expect(domainMayJoin('dana@notsprocket.test', allowed)).toBe(false);
    expect(domainMayJoin('dana@sprocket.test.example', allowed)).toBe(false);
    expect(domainMayJoin('sprocket.test@example.test', allowed)).toBe(false);
  });
});
