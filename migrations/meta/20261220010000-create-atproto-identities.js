/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase A (ATProto): link one Atmosphere DID to a local account.
  // OAuth session material is stored encrypted at rest (see api/atproto/crypto).
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('AtprotoIdentities', {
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
      did: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      handle: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      pds_url: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      encrypted_session: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      scopes: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      claimed_at: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      last_verified_at: {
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

    await queryInterface.addIndex('AtprotoIdentities', ['did'], {
      unique: true,
      name: 'atproto_identities_did_unique',
    });
    await queryInterface.addIndex('AtprotoIdentities', ['account_id'], {
      name: 'atproto_identities_account_id',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AtprotoIdentities');
  },
};
