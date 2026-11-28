/* eslint import/no-dynamic-require: 0, global-require: 0 */
const debug = require('debug')('watchlist:models');
const fs = require('fs');
const path = require('path');
const Sequelize = require('sequelize');

/**
 * Build the domain (tenant) model registry on an existing Sequelize
 * instance. Every account gets its own SQLite file; this is the model
 * factory used by the tenant manager. The control plane lives in
 * `models/meta/` and is built separately.
 * @param {import('sequelize').Sequelize} sequelize
 */
function buildTenantModels(sequelize) {
  const registry = {};
  fs
    .readdirSync(__dirname)
    .filter((file) => (
      file.indexOf('.') !== 0
      && file !== 'index.js'
      && file !== 'tenant.js'
      && file !== 'meta'
      && file.slice(-3) === '.js'
      && file.indexOf('.test.js') === -1
      && fs.statSync(path.join(__dirname, file)).isFile()
    ))
    .forEach((file) => {
      const model = require(path.join(__dirname, file))(sequelize, Sequelize.DataTypes);
      debug(`Adding tenant model ${model.name}`);
      registry[model.name] = model;
    });

  Object.keys(registry).forEach((modelName) => {
    if (registry[modelName].associate) {
      registry[modelName].associate(registry);
    }
  });

  return registry;
}

module.exports = {
  buildTenantModels,
};
