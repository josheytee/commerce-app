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
    expect(problems({ ...base, NODE_ENV: 'production' })).toEqual(expect.arrayContaining([
      'APP_URL',
      'FLUTTERWAVE_SECRET_HASH',
      'FLUTTERWAVE_SECRET_KEY',
    ]));
  });

  // P0-5: a production deploy refuses to boot with settings that lose
  // uploads, expose private files, or share one rate-limit bucket.
  const production = {
    ...base,
    NODE_ENV: 'production',
    DB_HOST: 'db.internal',
    APP_URL: 'https://ojalanta.com',
    FLUTTERWAVE_SECRET_KEY: 'k',
    FLUTTERWAVE_SECRET_HASH: 'h',
    CORS_ORIGINS: 'https://ojalanta.com,https://shop.ojalanta.com',
    TRUST_PROXY: '1',
    SMTP_HOST: 'smtp.example.com',
    MAIL_FROM: 'Ojalanta <no-reply@ojalanta.com>',
    MEDIA_STORAGE: 's3',
    S3_BUCKET: 'ojalanta-media',
    S3_REGION: 'eu-central-1',
    S3_ACCESS_KEY_ID: 'a',
    S3_SECRET_ACCESS_KEY: 's',
    S3_PRIVATE_BUCKET: 'ojalanta-private',
  };

  it('accepts a complete production setup', () => {
    expect(problems(production)).toEqual([]);
  });

  it('refuses local disk storage in production', () => {
    expect(problems({ ...production, MEDIA_STORAGE: 'local' })).toEqual(['MEDIA_STORAGE']);
    const { MEDIA_STORAGE: _m, ...unset } = production;
    expect(problems(unset)).toContain('MEDIA_STORAGE');
  });

  it('needs a separate private bucket in production', () => {
    const { S3_PRIVATE_BUCKET: _p, ...noPrivate } = production;
    expect(problems(noPrivate)).toEqual(['S3_PRIVATE_BUCKET']);
    expect(problems({ ...production, S3_PRIVATE_BUCKET: 'ojalanta-media' })).toEqual(['S3_PRIVATE_BUCKET']);
  });

  it('needs bucket credentials, proxy trust, CORS, email and a DB host in production', () => {
    const missing = ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'TRUST_PROXY', 'CORS_ORIGINS', 'SMTP_HOST', 'DB_HOST'];
    const env: Record<string, string> = { ...production };
    for (const k of missing) delete env[k];
    expect(problems(env)).toEqual([...missing].sort());
    const { MAIL_FROM: _f, ...noFrom } = production;
    expect(problems(noFrom)).toEqual(['MAIL_FROM']);
  });

  it('rejects malformed values', () => {
    expect(problems({ ...base, PORT: 'eighty', PLATFORM_ADMIN_USER_IDS: '1,two', MEDIA_STORAGE: 's3' })).toEqual([
      'PLATFORM_ADMIN_USER_IDS',
      'PORT',
      'S3_BUCKET',
      'S3_REGION',
    ]);
  });

  // DEP-5: rate limits are tuned per environment, never silently ignored.
  it('accepts rate limits as positive whole numbers and refuses anything else', () => {
    const limits = { RATE_LIMIT_PER_MINUTE: '300', API_CLIENT_RATE_LIMIT_PER_MINUTE: '1200', SENSITIVE_RATE_LIMIT_PER_MINUTE: '20' };
    expect(check({ ...base, ...limits }).error).toBeUndefined();
    expect(problems({ ...base, RATE_LIMIT_PER_MINUTE: '0', API_CLIENT_RATE_LIMIT_PER_MINUTE: 'lots', SENSITIVE_RATE_LIMIT_PER_MINUTE: '2.5' })).toEqual([
      'API_CLIENT_RATE_LIMIT_PER_MINUTE',
      'RATE_LIMIT_PER_MINUTE',
      'SENSITIVE_RATE_LIMIT_PER_MINUTE',
    ]);
  });

  it('allows variables it does not know', () => {
    expect(check({ ...base, SOMETHING_ELSE: 'x' }).error).toBeUndefined();
  });
});
