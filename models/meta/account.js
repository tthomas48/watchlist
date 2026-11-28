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
    }
  }
  Account.init({
    // Nullable: trakt-transition accounts add one later; there are no
    // passwords anywhere in this system.
    email: DataTypes.STRING,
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
    // Transitional per-user Trakt fields — dropped in phase 3.
    trakt_id: DataTypes.STRING,
    trakt_username: DataTypes.STRING,
    trakt_access_token: DataTypes.STRING,
    trakt_refresh_token: DataTypes.STRING,
  }, {
    sequelize,
    modelName: 'Account',
  });
  return Account;
};
