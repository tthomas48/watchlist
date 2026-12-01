/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 2: overlapping episode checks (button vs button, later button vs
  // the phase-3 sweep) must be a harmless constraint rejection instead of
  // duplicate rows corrupting auto-advance. The old refresh paths never
  // enforced uniqueness, so dedupe first (keep the lowest id per
  // watchable/season/episode), then add the guard.
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      `DELETE FROM Episodes
       WHERE id NOT IN (
         SELECT MIN(id) FROM Episodes GROUP BY watchable_id, season, episode
       )`,
      { type: Sequelize.QueryTypes.DELETE },
    );
    await queryInterface.addIndex('Episodes', ['watchable_id', 'season', 'episode'], {
      unique: true,
      name: 'episodes_watchable_season_episode',
    });
  },
  async down(queryInterface) {
    await queryInterface.removeIndex('Episodes', 'episodes_watchable_season_episode');
  },
};
