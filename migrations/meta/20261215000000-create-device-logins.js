/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 6: TV/device activation rows
  // (docs/multitenant/PHASE6_DEVICE_LOGIN.md §2).
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('DeviceLogins', {
      id: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.UUID,
      },
      user_code: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      device_name: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      client_type: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'other',
      },
      status: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: 'pending',
      },
      account_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'Accounts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      api_token_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'ApiTokens', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      email_requested: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      link_token_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'EmailTokens', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      expires_at: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      approved_at: {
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
    await queryInterface.addIndex('DeviceLogins', ['user_code'], {
      unique: true,
      name: 'device_logins_user_code_unique',
    });
    await queryInterface.addIndex('DeviceLogins', ['status'], {
      name: 'device_logins_status',
    });
    await queryInterface.addIndex('DeviceLogins', ['expires_at'], {
      name: 'device_logins_expires_at',
    });

    // Flow B mints EmailTokens before the account exists; account_id
    // stays null until the link is redeemed.
    await queryInterface.changeColumn('EmailTokens', 'account_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'Accounts', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.dropTable('DeviceLogins');
    await queryInterface.changeColumn('EmailTokens', 'account_id', {
      type: Sequelize.INTEGER,
      allowNull: false,
      references: { model: 'Accounts', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    });
  },
};
