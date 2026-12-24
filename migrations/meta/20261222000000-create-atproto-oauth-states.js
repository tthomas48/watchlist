/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase A hardening: persist OAuth state/PKCE data across restarts.
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('AtprotoOAuthStates', {
      id: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.UUID,
      },
      key: {
        type: Sequelize.STRING,
        allowNull: false,
      },
      value: {
        type: Sequelize.TEXT,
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

    await queryInterface.addIndex('AtprotoOAuthStates', ['key'], {
      unique: true,
      name: 'atproto_oauth_states_key_unique',
    });
    await queryInterface.addIndex('AtprotoOAuthStates', ['expires_at'], {
      name: 'atproto_oauth_states_expires_at',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AtprotoOAuthStates');
  },
};
