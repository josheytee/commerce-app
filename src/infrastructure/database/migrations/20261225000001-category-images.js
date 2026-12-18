'use strict';

/**
 * The categories seeder set image to /images/categories/*.jpg, files that
 * exist in no app, so every category showed a broken picture. Clear those
 * paths (only those): staff upload real pictures in the platform admin.
 * Nothing to restore on down: the files never existed.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `UPDATE "categories" SET "image" = NULL WHERE "image" LIKE '/images/categories/%'`,
    );
  },

  async down() {},
};
