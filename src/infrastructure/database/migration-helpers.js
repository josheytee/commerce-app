'use strict';

// Shared helpers for migrations. Kept outside migrations/ so the CLI
// doesn't run this file as a migration.

/**
 * Add a foreign key once both tables exist, unless it is already there.
 * For references to a table created by a later migration: call it from the
 * migration that creates the referenced table.
 */
async function addForeignKeyIfMissing(queryInterface, { table, column, references, onDelete = 'SET NULL', onUpdate = 'CASCADE' }) {
  const name = `${table}_${column}_fkey`;
  await queryInterface.sequelize.query(`
    DO $$ BEGIN
      IF to_regclass('${table}') IS NOT NULL AND to_regclass('${references}') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}') THEN
        ALTER TABLE "${table}" ADD CONSTRAINT "${name}"
          FOREIGN KEY ("${column}") REFERENCES "${references}"(id)
          ON DELETE ${onDelete} ON UPDATE ${onUpdate};
      END IF;
    END $$
  `);
}

async function dropForeignKeyIfExists(queryInterface, { table, column }) {
  await queryInterface.sequelize.query(
    `ALTER TABLE IF EXISTS "${table}" DROP CONSTRAINT IF EXISTS "${table}_${column}_fkey"`,
  );
}

module.exports = { addForeignKeyIfMissing, dropForeignKeyIfExists };
