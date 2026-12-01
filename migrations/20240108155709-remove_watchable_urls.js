const debug = require('debug')('watchlist:migration');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // first we're going to add a web_url field to the watchables table
    // second we're going to find the url rows that match 'web'
    // and assign their value to the matching watchable's web_url field
    // third we're going to drop the watchable_urls table
    const urls = await queryInterface.sequelize.query(
      'SELECT * FROM "WatchableUrls"',
      { type: Sequelize.QueryTypes.SELECT },
    );
    await queryInterface.addColumn('Watchables', 'web_url', {
      type: Sequelize.STRING,
    });

    const webUrls = urls.filter((url) => url.service_type === 'web');
    for (let i = 0; i < webUrls.length; i += 1) {
      const webUrl = webUrls[i];
      try {
        // eslint-disable-next-line no-await-in-loop
        await queryInterface.sequelize.query(
          'UPDATE "Watchables" SET web_url = :url WHERE id = :id',
          { replacements: { url: webUrl.url, id: webUrl.watchable_id } },
        );
      } catch (e) {
        debug('error trying to save', webUrl, e);
      }
    }

    await queryInterface.dropTable('WatchableUrls');
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.createTable('WatchableUrls', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      watchable_id: {
        type: Sequelize.INTEGER,
        references: {
          model: {
            tableName: 'watchables',
          },
          key: 'id',
        },
        onDelete: 'CASCADE',
        allowNull: false,
      },
      url: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      service_type: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      custom: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      provider_id: {
        type: Sequelize.STRING,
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
    await queryInterface.removeColumn('Watchables', 'web_url');
  },
};
