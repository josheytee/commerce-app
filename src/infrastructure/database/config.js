// Sequelize CLI config. Reads the same DB_* variables as DatabaseModule.
// Never put real credentials in this file: it is committed.
const env = process.env;

const fromEnv = (defaults = {}) => ({
  dialect: 'postgres',
  host: env.DB_HOST || defaults.host,
  port: Number(env.DB_PORT || defaults.port || 5432),
  username: env.DB_USER || defaults.username,
  password: env.DB_PASSWORD || defaults.password,
  database: env.DB_NAME || defaults.database,
  dialectOptions:
    env.DB_SSL === 'true'
      ? { ssl: { require: true, rejectUnauthorized: false } }
      : undefined,
});

module.exports = {
  // Local development database only.
  development: fromEnv({
    host: '127.0.0.1',
    username: 'macpro',
    password: '123456',
    database: 'jart',
  }),
  test: fromEnv({
    host: 'localhost',
    username: 'roku',
    password: 'roku',
    database: 'test',
  }),
  // Staging/production: every value must come from the environment.
  production: fromEnv(),
};
