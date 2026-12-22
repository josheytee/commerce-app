/**
 * Builds the integration-test schema the way production gets it: by running
 * every migration on an empty database. Each test file then copies it
 * (CREATE DATABASE ... TEMPLATE, see test-db.ts), so the suites exercise the
 * real migrated schema, never models.sync().
 */
require('dotenv/config');
const { execFileSync } = require('child_process');
const { randomBytes } = require('crypto');
const path = require('path');
const { Client } = require('pg');

function admin() {
  return new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database: 'postgres',
  });
}

module.exports = async function globalSetup() {
  const name = `ojalanta_it_tpl_${randomBytes(4).toString('hex')}`;
  const c = admin();
  await c.connect();
  await c.query(`CREATE DATABASE ${name}`);
  await c.end();
  const root = path.resolve(__dirname, '../..');
  try {
    execFileSync(process.execPath, [require.resolve('sequelize-cli/lib/sequelize'), 'db:migrate', '--env', 'test'], {
      cwd: root,
      env: { ...process.env, DB_NAME: name, NODE_ENV: 'test' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (e) {
    await dropDatabase(name);
    throw new Error(`Migrations failed on an empty database:\n${e.stderr || e.message}`);
  }
  process.env.OJALANTA_IT_TEMPLATE = name;
};

async function dropDatabase(name) {
  const c = admin();
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await c.end();
}
module.exports.dropDatabase = dropDatabase;
