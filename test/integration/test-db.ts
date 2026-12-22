/**
 * Throwaway Postgres database for integration tests.
 *
 * Uses the DB_HOST/DB_PORT/DB_USER/DB_PASSWORD of the environment (.env)
 * and creates a new database named ojalanta_it_<random>, which is dropped
 * afterwards. It never touches DB_NAME. The new database is a copy of the
 * migrated template made by global-setup.js.
 */
import { Client } from 'pg';
import { randomBytes } from 'crypto';

export interface TestDb {
  name: string;
  drop(): Promise<void>;
}

function adminClient(): Client {
  return new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
}

export async function createTestDb(opts: { empty?: boolean } = {}): Promise<TestDb> {
  const name = `ojalanta_it_${randomBytes(4).toString('hex')}`;
  const admin = adminClient();
  await admin.connect();
  const template = process.env.OJALANTA_IT_TEMPLATE;
  if (opts.empty) await admin.query(`CREATE DATABASE ${name}`);
  else if (!template) throw new Error('No migrated template database: run through jest-integration.json (global-setup.js)');
  else await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  await admin.end();
  process.env.DB_NAME = name;
  return {
    name,
    async drop() {
      const c = adminClient();
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
