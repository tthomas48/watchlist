/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Atmosphere-only login: accounts may be identified by DID without email.
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Accounts', 'email', {
      type: Sequelize.STRING,
      allowNull: true,
    });
  },
  async down(queryInterface, Sequelize) {
    await queryInterface.changeColumn('Accounts', 'email', {
      type: Sequelize.STRING,
      allowNull: false,
    });
  },
};
