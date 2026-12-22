/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase A hardening: explicit confirmation before linking an Atmosphere DID.
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('AtprotoOAuthClaims', {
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

    await queryInterface.addIndex('AtprotoOAuthClaims', ['account_id'], {
      name: 'atproto_oauth_claims_account_id',
    });
    await queryInterface.addIndex('AtprotoOAuthClaims', ['did'], {
      name: 'atproto_oauth_claims_did',
    });
    await queryInterface.addIndex('AtprotoOAuthClaims', ['expires_at'], {
      name: 'atproto_oauth_claims_expires_at',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AtprotoOAuthClaims');
  },
};
