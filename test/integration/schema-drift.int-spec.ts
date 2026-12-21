/**
 * P0-6: the schema the migrations build matches what the models describe,
 * apart from the reviewed differences in schema-drift.baseline.txt. Any new
 * difference fails, and a fixed one must be taken out of the baseline.
 *
 * Runs in its own file: it boots the app on a sync()-built database, and
 * sequelize-typescript binds the model classes to the last app booted.
 */
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { startTestApp, TestApp } from './app';
import { createTestDb, TestDb } from './test-db';
import { diffSchemas, snapshotSchema } from './schema-snapshot';

const BASELINE = join(__dirname, 'schema-drift.baseline.txt');

describe('schema drift between migrations and models', () => {
  let models: TestApp;
  let migrated: TestDb;

  beforeAll(async () => {
    models = await startTestApp({ schema: 'models' });
    const modelsDb = process.env.DB_NAME;
    migrated = await createTestDb(); // a plain copy of the migrated template
    process.env.DB_NAME = modelsDb;
  });
  afterAll(async () => {
    await migrated?.drop();
    await models?.close();
  });

  it('has no drift beyond the reviewed baseline', async () => {
    const drift = diffSchemas(
      await snapshotSchema(models.sequelize.config.database),
      await snapshotSchema(migrated.name),
    );
    const header = readFileSync(BASELINE, 'utf8').split('\n').filter((l) => l.startsWith('#'));
    if (process.env.UPDATE_SCHEMA_BASELINE === '1') {
      writeFileSync(BASELINE, [...header, ...drift, ''].join('\n'));
    }
    const baseline = readFileSync(BASELINE, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
    expect({ new: drift.filter((d) => !baseline.includes(d)), fixed: baseline.filter((b) => !drift.includes(b)) })
      .toEqual({ new: [], fixed: [] });
  });
});
