/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('AtRecordLinks', {
      id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
      },
      location: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      authorityDid: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      spaceType: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      collection: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      rkey: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      uri: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      cid: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      rev: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      localTable: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      localId: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      canonical: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      lastPushedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      lastPulledAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      syncError: {
        type: Sequelize.TEXT,
        allowNull: true,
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

    await queryInterface.addIndex('AtRecordLinks', ['location', 'collection', 'rkey', 'localTable', 'localId'], {
      unique: true,
      name: 'at_record_links_location_collection_rkey_local_unique',
    });
    await queryInterface.addIndex('AtRecordLinks', ['localTable', 'localId'], {
      name: 'at_record_links_local_idx',
    });
    await queryInterface.addIndex('AtRecordLinks', ['uri'], {
      name: 'at_record_links_uri_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AtRecordLinks');
  },
};
