/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 3: shared read-only Trakt metadata cache
  // (docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §2). One row per canonical
  // (method, params) pair, shared across every tenant — this is what keeps
  // the daily episode sweep to one fetch per distinct show.
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('TraktMetaCache', {
      cache_key: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.STRING,
      },
      payload: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      fetched_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('TraktMetaCache');
  },
};
