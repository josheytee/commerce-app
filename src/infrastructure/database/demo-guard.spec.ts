/* eslint-disable @typescript-eslint/no-var-requires */
// P0-4: undoing the role seeder deletes every role and permission (and every
// member's grants). It must never run against production.
const roleSeeder = require('./seeders/20260302000002-role-data.js');
const { isProductionTarget } = require('./demo-guard');

describe('role seeder down() in production', () => {
  const savedEnv = process.env.NODE_ENV;
  const savedSeqEnv = process.env.SEQUELIZE_ENV;
  const savedArgv = process.argv;
  afterEach(() => {
    process.env.NODE_ENV = savedEnv;
    if (savedSeqEnv === undefined) delete process.env.SEQUELIZE_ENV;
    else process.env.SEQUELIZE_ENV = savedSeqEnv;
    process.argv = savedArgv;
  });

  const queryInterface = () => ({
    bulkDelete: jest.fn().mockResolvedValue(undefined),
    sequelize: { query: jest.fn().mockResolvedValue(undefined) },
  });

  it.each([
    ['NODE_ENV=production', () => { process.env.NODE_ENV = 'production'; }],
    ['--env production', () => { process.env.NODE_ENV = 'test'; process.argv = [...savedArgv, '--env', 'production']; }],
    ['--env=production', () => { process.env.NODE_ENV = 'test'; process.argv = [...savedArgv, '--env=production']; }],
    ['SEQUELIZE_ENV=production', () => { process.env.NODE_ENV = 'test'; process.env.SEQUELIZE_ENV = 'production'; }],
  ])('refuses with %s and deletes nothing', async (_label, setup) => {
    setup();
    expect(isProductionTarget()).toBe(true);
    const qi = queryInterface();
    await expect(roleSeeder.down(qi)).rejects.toThrow(/production/);
    expect(qi.bulkDelete).not.toHaveBeenCalled();
    expect(qi.sequelize.query).not.toHaveBeenCalled();
  });

  it('still undoes outside production', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.SEQUELIZE_ENV;
    expect(isProductionTarget()).toBe(false);
    const qi = queryInterface();
    await roleSeeder.down(qi);
    expect(qi.bulkDelete).toHaveBeenCalledWith('roles', null, {});
  });
});
