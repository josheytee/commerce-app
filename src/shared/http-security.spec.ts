import { corsOrigins } from './http-security';

describe('corsOrigins', () => {
  it('uses the CORS_ORIGINS allowlist, trimming spaces and trailing slashes', () => {
    expect(
      corsOrigins({ CORS_ORIGINS: 'https://shop.example.com/, https://admin.example.com', NODE_ENV: 'production' }),
    ).toEqual(['https://shop.example.com', 'https://admin.example.com']);
  });

  it('allows any origin only in development when unset', () => {
    expect(corsOrigins({ NODE_ENV: 'development' })).toBe(true);
  });

  it('allows no cross-origin access elsewhere when unset', () => {
    expect(corsOrigins({ NODE_ENV: 'production' })).toBe(false);
    expect(corsOrigins({})).toBe(false);
  });
});
