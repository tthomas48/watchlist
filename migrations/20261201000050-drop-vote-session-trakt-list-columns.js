/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 2: vote sessions key on the local Lists.id; the Trakt list
  // provenance columns go away (list_id is authoritative).
  async up(queryInterface) {
    await queryInterface.removeColumn('VoteSessions', 'trakt_list_id');
    await queryInterface.removeColumn('VoteSessions', 'trakt_list_user_slug');
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.addColumn('VoteSessions', 'trakt_list_id', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('VoteSessions', 'trakt_list_user_slug', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },
};
