/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 4: open-join anti-ballot-stuffing — join mints a
  // per-participant secret; start/vote must present it. Only the sha256
  // is stored (same pattern as EmailTokens / ApiTokens). Nullable so
  // pre-existing rows from in-flight sessions expire naturally (4h TTL)
  // instead of blocking the migration.
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('VoteParticipants', 'token_hash', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('VoteParticipants', 'token_hash');
  },
};
