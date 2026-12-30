/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const table = await queryInterface.describeTable('Settings');
    if (Object.prototype.hasOwnProperty.call(table, 'googletv_host')) {
      await queryInterface.removeColumn('Settings', 'googletv_host');
    }
    if (Object.prototype.hasOwnProperty.call(table, 'googletv_port')) {
      await queryInterface.removeColumn('Settings', 'googletv_port');
    }
  },

  async down(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('Settings');
    if (!Object.prototype.hasOwnProperty.call(table, 'googletv_host')) {
      await queryInterface.addColumn('Settings', 'googletv_host', {
        type: Sequelize.STRING,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(table, 'googletv_port')) {
      await queryInterface.addColumn('Settings', 'googletv_port', {
        type: Sequelize.STRING,
      });
    }
  },
};
