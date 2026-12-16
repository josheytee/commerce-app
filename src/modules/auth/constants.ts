/**
 * JWT settings come from the environment. Read lazily: this file is imported
 * before ConfigModule loads .env, so reading process.env at import time would
 * see nothing locally.
 */
const MIN_SECRET_LENGTH = 32;

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters long`,
    );
  }
  return secret;
}

export function getJwtExpiresIn(): string {
  return process.env.JWT_EXPIRES_IN || '60m';
}

export const jwtConstants = {
  get secret(): string {
    return getJwtSecret();
  },
};
