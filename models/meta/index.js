/* eslint import/no-dynamic-require: 0, global-require: 0 */
const fs = require('fs');
const path = require('path');
const Sequelize = require('sequelize');

const debug = require('debug')('watchlist:meta');

/**
 * Build the control-plane model registry on an existing Sequelize instance.
 * @param {import('sequelize').Sequelize} sequelize
 */
function buildMetaModels(sequelize) {
  const registry = {};
  fs
    .readdirSync(__dirname)
    .filter((file) => (
      file.indexOf('.') !== 0
      && file !== path.basename(__filename)
      && file.slice(-3) === '.js'
      && file.indexOf('.test.js') === -1
    ))
    .forEach((file) => {
      const model = require(path.join(__dirname, file))(sequelize, Sequelize.DataTypes);
      debug(`Adding meta model ${model.name}`);
      registry[model.name] = model;
    });

  Object.keys(registry).forEach((modelName) => {
    if (registry[modelName].associate) {
      registry[modelName].associate(registry);
    }
  });

  return registry;
}

/**
 * Create the control-plane database handle (${dataDir}/meta.sqlite).
 * @param {{ dataDir: string }} opts
 */
function createMetaDb({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const sequelize = new Sequelize({
    dialect: 'sqlite',
    storage: path.join(dataDir, 'meta.sqlite'),
    logging: false,
    pool: {
      // Per-connection busy_timeout (phase 4): the meta DB overlaps
      // vote-code writes and session activity.
      afterCreate: require('../../api/tenants/manager').sqliteAfterCreate,
    },
  });
  return { sequelize, models: buildMetaModels(sequelize) };
}

module.exports = {
  buildMetaModels,
  createMetaDb,
};
