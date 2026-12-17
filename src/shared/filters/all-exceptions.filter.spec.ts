import { ArgumentsHost, Logger } from '@nestjs/common';
import { UniqueConstraintError, ValidationErrorItem } from 'sequelize';
import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown) {
  let status = 0;
  let body: any;
  const res = {
    status: (s: number) => ((status = s), res),
    json: (b: any) => (body = b),
  };
  const req = { url: '/api/x', method: 'POST', ip: '::1', get: () => 'jest' };
  const host = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return { status, body };
}

describe('AllExceptionsFilter', () => {
  const env = process.env.NODE_ENV;
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => (process.env.NODE_ENV = env));
  afterAll(() => jest.restoreAllMocks());

  it('maps unique violations to 409 without echoing submitted values', () => {
    process.env.NODE_ENV = 'production';
    const err = new UniqueConstraintError({
      errors: [new (ValidationErrorItem as any)('email must be unique', 'unique violation', 'email', 'victim@example.com')],
      fields: { email: 'victim@example.com' },
    });
    const { status, body } = run(err);
    expect(status).toBe(409);
    expect(body.errorCode).toBe('DUPLICATE_ENTRY');
    expect(JSON.stringify(body)).not.toContain('victim@example.com');
  });

  it('hides internal error messages outside development', () => {
    process.env.NODE_ENV = 'production';
    const { status, body } = run(new Error('relation "shipments" does not exist'));
    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(body.details).toBeUndefined();
  });

  it('shows internal error messages in development', () => {
    process.env.NODE_ENV = 'development';
    const { body } = run(new Error('relation "shipments" does not exist'));
    expect(body.message).toContain('shipments');
  });
});
