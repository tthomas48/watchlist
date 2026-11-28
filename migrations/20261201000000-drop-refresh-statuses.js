/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 2: the 24h Trakt refresh pipeline is deleted; "new episodes"
  // becomes an explicit on-demand check (api/episode_check_service.js).
  async up(queryInterface) {
    await queryInterface.dropTable('RefreshStatuses');
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.createTable('RefreshStatuses', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      trakt_list_id: {
        type: Sequelize.STRING,
      },
      lastRefresh: {
        type: Sequelize.DATE,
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
};
