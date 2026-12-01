/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 7: WebAuthn passkeys
  // (docs/multitenant/PHASE7_PASSKEYS.md §3).
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('Passkeys', {
      id: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.UUID,
      },
      account_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Accounts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      credential_id: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      public_key: {
        type: Sequelize.TEXT,
        allowNull: false,
      },
      counter: {
        type: Sequelize.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      transports: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      device_type: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      backed_up: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      name: {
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
    await queryInterface.addIndex('Passkeys', ['credential_id'], {
      unique: true,
      name: 'passkeys_credential_id_unique',
    });
    await queryInterface.addIndex('Passkeys', ['account_id'], {
      name: 'passkeys_account_id',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('Passkeys');
  },
};
