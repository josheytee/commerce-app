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
/**
 * True when this run targets production: NODE_ENV=production, or
 * sequelize-cli's --env production (or SEQUELIZE_ENV when no --env is given).
 */
function isProductionTarget() {
  const env = process.env.NODE_ENV || '';
  const cliEnv = (() => {
    const i = process.argv.indexOf('--env');
    if (i >= 0) return process.argv[i + 1];
    const eq = process.argv.find((a) => a.startsWith('--env='));
    return eq ? eq.slice('--env='.length) : process.env.SEQUELIZE_ENV || '';
  })();
  return env === 'production' || cliEnv === 'production';
}

function skipDemoSeed(name) {
  if (isProductionTarget()) {
    console.log(`[seed] ${name}: skipped, demo data is never seeded in production`);
    return true;
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    console.log(`[seed] ${name}: skipped (set ALLOW_DEMO_SEED=true to seed demo data)`);
    return true;
  }
  return false;
}

module.exports = { skipDemoSeed, isProductionTarget };
