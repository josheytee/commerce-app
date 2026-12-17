'use strict';

/**
 * Hard-deleting a row (by hand in a DB client, or by a future bug) must
 * not silently erase business records. These foreign keys cascaded:
 *
 *   users     -> vendors, customers, audit_logs   (a user row took a whole
 *   vendors   -> stores, products                  catalogue and the audit
 *   stores    -> products                          trail with it)
 *   addresses -> stores                           (deleting an address
 *                                                  deleted the store)
 *
 * They become RESTRICT (delete the children first, or soft-delete as the
 * app does), and a store's address becomes SET NULL. Constraints are found
 * by column, so this works whatever they are named; it is idempotent.
 */
const CHANGES = [
  ['vendors', 'user_id', 'users', 'RESTRICT'],
  ['customers', 'user_id', 'users', 'RESTRICT'],
  ['audit_logs', 'user_id', 'users', 'RESTRICT'],
  ['stores', 'vendor_id', 'vendors', 'RESTRICT'],
  ['products', 'vendor_id', 'vendors', 'RESTRICT'],
  ['products', 'store_id', 'stores', 'RESTRICT'],
  ['stores', 'address_id', 'addresses', 'SET NULL'],
];

async function setOnDelete(sequelize, transaction, [table, column, parent, action]) {
  const [found] = await sequelize.query(
    `SELECT con.conname
       FROM pg_constraint con
       JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
      WHERE con.contype = 'f'
        AND con.conrelid = to_regclass(:table)
        AND con.confrelid = to_regclass(:parent)
        AND array_length(con.conkey, 1) = 1
        AND a.attname = :column`,
    { replacements: { table, parent, column }, transaction },
  );
  if (!found.length) return; // table or key absent on this database
  for (const { conname } of found) {
    await sequelize.query(`ALTER TABLE "${table}" DROP CONSTRAINT "${conname}"`, { transaction });
  }
  await sequelize.query(
    `ALTER TABLE "${table}" ADD CONSTRAINT "${table}_${column}_fkey"
       FOREIGN KEY ("${column}") REFERENCES "${parent}" ("id")
       ON UPDATE CASCADE ON DELETE ${action}`,
    { transaction },
  );
}

module.exports = {
  async up(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.transaction(async (transaction) => {
      for (const change of CHANGES) await setOnDelete(sequelize, transaction, change);
    });
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.transaction(async (transaction) => {
      for (const [table, column, parent] of CHANGES) {
        await setOnDelete(sequelize, transaction, [table, column, parent, 'CASCADE']);
      }
    });
  },
};
