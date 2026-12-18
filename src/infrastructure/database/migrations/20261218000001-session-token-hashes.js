'use strict';

/**
 * Sessions become the only login mechanism (see modules/auth/session):
 * opaque access and refresh tokens, stored only as SHA-256 hashes.
 *
 * Existing sessions held plaintext JWTs and are removed, so everyone
 * logs in again once after this migration.
 *
 * Also: gender and phone_number become optional at sign-up (the
 * storefront form collects neither, so sign-up always failed).
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      DELETE FROM sessions;
      ALTER TABLE sessions ALTER COLUMN token DROP NOT NULL;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS token_hash VARCHAR(64);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS refresh_token_hash VARCHAR(64);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS previous_refresh_token_hash VARCHAR(64);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS refresh_expires_at TIMESTAMPTZ;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent VARCHAR(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip VARCHAR(64);
      CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_hash_uq ON sessions (token_hash);
      CREATE UNIQUE INDEX IF NOT EXISTS sessions_refresh_token_hash_uq ON sessions (refresh_token_hash);
      CREATE INDEX IF NOT EXISTS sessions_previous_refresh_idx ON sessions (previous_refresh_token_hash);
      CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

      ALTER TABLE users ALTER COLUMN gender DROP NOT NULL;
      ALTER TABLE users ALTER COLUMN phone_number DROP NOT NULL;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX IF EXISTS sessions_token_hash_uq;
      DROP INDEX IF EXISTS sessions_refresh_token_hash_uq;
      DROP INDEX IF EXISTS sessions_previous_refresh_idx;
      ALTER TABLE sessions
        DROP COLUMN IF EXISTS token_hash,
        DROP COLUMN IF EXISTS refresh_token_hash,
        DROP COLUMN IF EXISTS previous_refresh_token_hash,
        DROP COLUMN IF EXISTS refresh_expires_at,
        DROP COLUMN IF EXISTS last_used_at,
        DROP COLUMN IF EXISTS revoked_at,
        DROP COLUMN IF EXISTS user_agent,
        DROP COLUMN IF EXISTS ip;
    `);
  },
};
