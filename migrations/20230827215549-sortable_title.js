/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.addColumn('Watchables', 'sortable_title', { type: 'TEXT' });
    // Backfill: recompute sortable_title for existing rows. Uses the
    // migration's own connection (not the global model registry) so it runs
    // correctly against any database, including per-tenant SQLite files.
    const watchables = await queryInterface.sequelize.query(
      'SELECT id, title FROM "Watchables"',
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    const tasks = [];
    for (let i = 0; i < watchables.length; i += 1) {
      const sortableTitle = String(watchables[i].title || '')
        .toLowerCase().replace(/^(the|a|an) /, '');
      tasks.push(queryInterface.sequelize.query(
        'UPDATE "Watchables" SET sortable_title = :sortableTitle WHERE id = :id',
        { replacements: { sortableTitle, id: watchables[i].id } },
      ));
    }
    await Promise.all(tasks);
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('Watchables', 'sortable_title');
  },
};
