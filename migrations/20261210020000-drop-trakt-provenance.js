/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 3: local is the only mode of existence. The Trakt list
  // provenance columns go away — everything is local now — while trakt_id,
  // imdb_id, and tmdb_id stay: they drive search, seasons, posters, and
  // rentals. Notifications.trakt_list_id is dead since phase 2 (routes
  // key on list_id) and goes in the same sweep.
  async up(queryInterface) {
    await queryInterface.removeColumn('Watchables', 'trakt_list_id');
    await queryInterface.removeColumn('Watchables', 'trakt_list_user_slug');
    await queryInterface.removeColumn('Watchables', 'local');
    await queryInterface.removeColumn('Lists', 'trakt_list_id');
    await queryInterface.removeColumn('Notifications', 'trakt_list_id');
    // Sequelize's SQLite removeColumn rebuilds the table from column defs
    // only — plain indexes do not survive the rebuild. The Watchables
    // list_id index is load-bearing for every list read and sweep job;
    // re-create it (and mirror in down(), whose addColumns rebuild too).
    // Unique indexes (e.g. the episodes composite) are unaffected because
    // this migration never touches those tables.
    await queryInterface.addIndex('Watchables', ['list_id'], {
      name: 'watchables_list_id',
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.addColumn('Watchables', 'trakt_list_id', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('Watchables', 'trakt_list_user_slug', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('Watchables', 'local', {
      type: Sequelize.BOOLEAN,
      allowNull: true,
    });
    await queryInterface.addColumn('Lists', 'trakt_list_id', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('Notifications', 'trakt_list_id', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addIndex('Watchables', ['list_id'], {
      name: 'watchables_list_id',
    });
  },
};
