/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Local lists (routes adopt them in phase 2; the schema lands now so the
    // conversion script can populate list_id in one pass).
    await queryInterface.createTable('Lists', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      name: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      description: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      position: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      // Provenance for lists converted from a legacy Trakt install.
      trakt_list_id: {
        type: Sequelize.STRING,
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

    await queryInterface.addColumn('Watchables', 'list_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });
    await queryInterface.addIndex('Watchables', ['list_id'], {
      name: 'watchables_list_id',
    });

    await queryInterface.addColumn('VoteSessions', 'list_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    // Local list key for notifications (conversion backfills; phase 2
    // switches routes to it).
    await queryInterface.addColumn('Notifications', 'list_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    // A tenant DB has exactly one owner: account-scoped columns go away.
    await queryInterface.removeIndex('People', 'people_user_id');
    await queryInterface.removeColumn('People', 'userId');
    await queryInterface.removeColumn('VoteSessions', 'host_user_id');
    await queryInterface.removeColumn('UserStreamingAccess', 'userId');

    // Sessions live in the control plane (meta.sqlite) now.
    await queryInterface.dropTable('Sessions');
    // The legacy per-install Users table is replaced by control-plane Accounts.
    await queryInterface.dropTable('Users');
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.createTable('Users', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      trakt_id: {
        type: Sequelize.STRING,
        unique: true,
      },
      username: {
        type: Sequelize.STRING,
      },
      private: {
        type: Sequelize.BOOLEAN,
      },
      name: {
        type: Sequelize.STRING,
      },
      vip: {
        type: Sequelize.BOOLEAN,
      },
      vip_ep: {
        type: Sequelize.BOOLEAN,
      },
      access_token: {
        type: Sequelize.STRING,
      },
      refresh_token: {
        type: Sequelize.STRING,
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

    await queryInterface.createTable('Sessions', {
      sid: {
        allowNull: false,
        autoIncrement: false,
        primaryKey: true,
        type: Sequelize.STRING(36),
      },
      expires: {
        type: Sequelize.DATE,
      },
      data: {
        type: Sequelize.TEXT,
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

    // SQLite cannot ADD COLUMN with inline UNIQUE/NOT NULL constraints;
    // re-add the account-scoped columns nullable and index separately.
    await queryInterface.addColumn('UserStreamingAccess', 'userId', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    });
    await queryInterface.addIndex('UserStreamingAccess', ['userId'], {
      unique: true,
      name: 'user_streaming_access_user_id_unique',
    });
    await queryInterface.addColumn('VoteSessions', 'host_user_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    });
    await queryInterface.addColumn('People', 'userId', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    });
    await queryInterface.addIndex('People', ['userId'], {
      name: 'people_user_id',
    });

    await queryInterface.removeColumn('VoteSessions', 'list_id');
    await queryInterface.removeColumn('Notifications', 'list_id');
    await queryInterface.removeIndex('Watchables', 'watchables_list_id');
    await queryInterface.removeColumn('Watchables', 'list_id');
    await queryInterface.dropTable('Lists');
  },
};
