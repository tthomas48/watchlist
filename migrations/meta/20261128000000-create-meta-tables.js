/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('Accounts', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      email: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      display_name: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      email_verified_at: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      role: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'user',
      },
      status: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'active',
      },
      trakt_id: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      // Transitional (dropped in phase 3): Trakt list ops need the user's
      // slug until local lists land.
      trakt_username: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      trakt_access_token: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      trakt_refresh_token: {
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
    await queryInterface.addIndex('Accounts', ['email'], {
      unique: true,
      name: 'accounts_email_unique',
    });
    await queryInterface.addIndex('Accounts', ['trakt_id'], {
      unique: true,
      name: 'accounts_trakt_id_unique',
    });

    await queryInterface.createTable('EmailTokens', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      account_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Accounts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      token_hash: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      type: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'login',
      },
      expires_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      used_at: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      // Optional per-type payload, e.g. the new address for
      // type='email_change' links.
      payload: {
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
    await queryInterface.addIndex('EmailTokens', ['account_id'], {
      name: 'email_tokens_account_id',
    });
    await queryInterface.addIndex('EmailTokens', ['token_hash'], {
      unique: true,
      name: 'email_tokens_token_hash_unique',
    });

    await queryInterface.createTable('ApiTokens', {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      account_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Accounts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      token_hash: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      label: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      last_used_at: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      revoked_at: {
        type: Sequelize.DATE,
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
    await queryInterface.addIndex('ApiTokens', ['token_hash'], {
      unique: true,
      name: 'api_tokens_token_hash_unique',
    });
    await queryInterface.addIndex('ApiTokens', ['account_id'], {
      name: 'api_tokens_account_id',
    });

    await queryInterface.createTable('AppConfig', {
      key: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.STRING,
      },
      value: {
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

    await queryInterface.createTable('VoteCodeIndex', {
      code: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.STRING(8),
      },
      account_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Accounts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      vote_session_id: {
        type: Sequelize.STRING(36),
        allowNull: false,
      },
      expires_at: {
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
    await queryInterface.addIndex('VoteCodeIndex', ['account_id'], {
      name: 'vote_code_index_account_id',
    });

    // connect-session-sequelize table (sessions live in the control plane)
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
  },

  async down(queryInterface) {
    await queryInterface.dropTable('Sessions');
    await queryInterface.dropTable('VoteCodeIndex');
    await queryInterface.dropTable('AppConfig');
    await queryInterface.dropTable('ApiTokens');
    await queryInterface.dropTable('EmailTokens');
    await queryInterface.dropTable('Accounts');
  },
};
