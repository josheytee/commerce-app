import { envSchema, envValidationOptions } from './env.validation';

const base = { DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd' };
const check = (env: Record<string, string>) => envSchema.validate(env, envValidationOptions);
const problems = (env: Record<string, string>) =>
  (check(env).error?.details ?? []).map((d) => d.path.join('.')).sort();

describe('environment validation', () => {
  it('accepts a minimal local setup and fills defaults', () => {
    const { error, value } = check(base);
    expect(error).toBeUndefined();
    expect(value.NODE_ENV).toBeUndefined();
    expect(value).toMatchObject({ DB_HOST: 'localhost', DB_PORT: 5432, DB_SSL: false, DB_LOG_SQL: false });
  });

  it('lists every missing database setting at once', () => {
    expect(problems({})).toEqual(['DB_NAME', 'DB_PASSWORD', 'DB_USER']);
  });

  it('requires payment keys and the storefront URL in production', () => {
    expect(problems({ ...base, NODE_ENV: 'production' })).toEqual([
      'APP_URL',
      'FLUTTERWAVE_SECRET_HASH',
      'FLUTTERWAVE_SECRET_KEY',
    ]);
  });

  it('rejects malformed values', () => {
    expect(problems({ ...base, PORT: 'eighty', PLATFORM_ADMIN_USER_IDS: '1,two', MEDIA_STORAGE: 's3' })).toEqual([
      'PLATFORM_ADMIN_USER_IDS',
      'PORT',
      'S3_BUCKET',
      'S3_REGION',
    ]);
  });

  it('allows variables it does not know', () => {
    expect(check({ ...base, SOMETHING_ELSE: 'x' }).error).toBeUndefined();
  });
});
