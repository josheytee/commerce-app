// Sequelize CLI config. Reads the same DB_* variables as DatabaseModule
// (from the environment, or the project's .env). There are no fallback
// databases: a migration always names its target explicitly, and the target
// (never the password) is printed first so nobody migrates an unidentified
// database by accident. Never put real credentials in this file.
try {
  require('dotenv').config(); // local .env; hosts set the environment directly
} catch {
  // dotenv not installed: the environment alone is used
}

const env = process.env;

function fromEnv() {
  const missing = ['DB_HOST', 'DB_NAME', 'DB_USER'].filter((k) => !env[k]);
  if (missing.length) {
    throw new Error(`Set ${missing.join(', ')} (in the environment or .env) to say which database to use.`);
  }
  if (!process.env.SEQUELIZE_CONFIG_QUIET) {
    console.error(`[db] target: ${env.DB_HOST}:${env.DB_PORT || 5432}/${env.DB_NAME} as ${env.DB_USER}`);
  }
  return {
    dialect: 'postgres',
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 5432),
    username: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    dialectOptions:
      env.DB_SSL === 'true'
        ? { ssl: { require: true, rejectUnauthorized: false } } // as DatabaseModule (audit B33)
        : undefined,
  };
}

// Same rules in every environment; the name only picks the label.
const config = {};
for (const name of ['development', 'test', 'production']) {
  Object.defineProperty(config, name, { enumerable: true, get: fromEnv });
}
module.exports = config;
