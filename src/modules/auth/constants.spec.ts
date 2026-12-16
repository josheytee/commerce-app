import { getJwtSecret, jwtConstants } from './constants';

describe('JWT secret', () => {
  const original = process.env.JWT_SECRET;
  afterEach(() => {
    process.env.JWT_SECRET = original;
  });

  it('throws when JWT_SECRET is missing', () => {
    delete process.env.JWT_SECRET;
    expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
  });

  it('throws when JWT_SECRET is too short', () => {
    process.env.JWT_SECRET = 'secretKey';
    expect(() => getJwtSecret()).toThrow(/at least 32/);
  });

  it('returns the configured secret, never a hard-coded default', () => {
    process.env.JWT_SECRET = 'x'.repeat(40);
    expect(getJwtSecret()).toBe('x'.repeat(40));
    expect(jwtConstants.secret).toBe('x'.repeat(40));
  });
});
