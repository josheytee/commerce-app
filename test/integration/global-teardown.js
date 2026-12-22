const { dropDatabase } = require('./global-setup');

module.exports = async function globalTeardown() {
  if (process.env.OJALANTA_IT_TEMPLATE) await dropDatabase(process.env.OJALANTA_IT_TEMPLATE);
};
