'use strict';

/**
 * Demo seeders create accounts with fixed, published passwords (e.g.
 * superadmin@ojalanta.com) and fake shops. They run only when asked for,
 * and never against production:
 *
 *   ALLOW_DEMO_SEED=true npm run db:seed:all
 *
 * Returns true when the seeder should skip. Reference-data seeders
 * (locations, categories, attributes) do not use this.
 */
function skipDemoSeed(name) {
  const env = process.env.NODE_ENV || '';
  const cliEnv = (() => {
    const i = process.argv.indexOf('--env');
    if (i >= 0) return process.argv[i + 1];
    const eq = process.argv.find((a) => a.startsWith('--env='));
    return eq ? eq.slice('--env='.length) : process.env.SEQUELIZE_ENV || '';
  })();
  if (env === 'production' || cliEnv === 'production') {
    console.log(`[seed] ${name}: skipped, demo data is never seeded in production`);
    return true;
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    console.log(`[seed] ${name}: skipped (set ALLOW_DEMO_SEED=true to seed demo data)`);
    return true;
  }
  return false;
}

module.exports = { skipDemoSeed };
