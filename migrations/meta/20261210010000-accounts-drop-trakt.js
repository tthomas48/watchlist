/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Phase 3: per-user Trakt identity is deleted. One application-level
  // account (AppConfig, scripts/trakt-app-auth.js) talks to Trakt
  // read-only; no account row carries a Trakt identity anymore. Email is
  // the only identity — every creation path has required one since phase 1.
  async up(queryInterface, Sequelize) {
    // Defensive gate: a NOT NULL constraint would fail mid-migration on a
    // pre-phase-3 Trakt-login account without an email. This runs at boot,
    // before the new server can serve the email-change route — point the
    // operator at fixes that work from this state.
    const [nullEmails] = await queryInterface.sequelize.query(
      'SELECT COUNT(*) AS c FROM Accounts WHERE email IS NULL',
      { type: Sequelize.QueryTypes.SELECT },
    );
    if (nullEmails.c > 0) {
      throw new Error(
        'every account needs an email before the Trakt identity columns can be dropped ('
        + `${nullEmails.c} account(s) have none). Fix before upgrading: boot the previous `
        + 'release and use POST /api/auth/account/email, or set it directly in the '
        + 'meta.sqlite database under your DATA_DIR (UPDATE Accounts SET email = ...). '
        + 'Then re-run.',
      );
    }
    await queryInterface.removeIndex('Accounts', 'accounts_trakt_id_unique');
    await queryInterface.removeColumn('Accounts', 'trakt_id');
    await queryInterface.removeColumn('Accounts', 'trakt_username');
    await queryInterface.removeColumn('Accounts', 'trakt_access_token');
    await queryInterface.removeColumn('Accounts', 'trakt_refresh_token');
    await queryInterface.changeColumn('Accounts', 'email', {
      type: Sequelize.STRING,
      allowNull: false,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Accounts', 'email', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    // SQLite cannot ADD COLUMN with inline UNIQUE; re-add nullable and
    // index separately (mirroring 20261128000000-create-meta-tables.js).
    await queryInterface.addColumn('Accounts', 'trakt_id', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addIndex('Accounts', ['trakt_id'], {
      unique: true,
      name: 'accounts_trakt_id_unique',
    });
    await queryInterface.addColumn('Accounts', 'trakt_username', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('Accounts', 'trakt_access_token', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('Accounts', 'trakt_refresh_token', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },
};
