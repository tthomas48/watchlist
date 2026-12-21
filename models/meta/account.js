const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Account extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      Account.hasMany(models.EmailToken, { foreignKey: 'account_id', as: 'emailTokens' });
      Account.hasMany(models.ApiToken, { foreignKey: 'account_id', as: 'apiTokens' });
      if (models.DeviceLogin) {
        Account.hasMany(models.DeviceLogin, { foreignKey: 'account_id', as: 'deviceLogins' });
      }
      if (models.Passkey) {
        Account.hasMany(models.Passkey, { foreignKey: 'account_id', as: 'passkeys' });
      }
      if (models.AtprotoIdentity) {
        Account.hasMany(models.AtprotoIdentity, { foreignKey: 'account_id', as: 'atprotoIdentities' });
      }
    }
  }
  Account.init({
    // Email is the only identity (phase 3): the transitional Trakt fields
    // are gone, and there are no passwords anywhere in this system.
    email: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    display_name: DataTypes.STRING,
    email_verified_at: DataTypes.DATE,
    role: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'user',
    },
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'active',
    },
  }, {
    sequelize,
    modelName: 'Account',
  });
  return Account;
};
