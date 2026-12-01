const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class DeviceLogin extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      DeviceLogin.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
      DeviceLogin.belongsTo(models.ApiToken, { foreignKey: 'api_token_id', as: 'apiToken' });
      DeviceLogin.belongsTo(models.EmailToken, { foreignKey: 'link_token_id', as: 'linkToken' });
    }
  }
  DeviceLogin.init({
    // UUID primary key — the secret deviceId handed to the TV client.
    id: {
      type: DataTypes.UUID,
      primaryKey: true,
      allowNull: false,
    },
    // Short human-facing code shown on the TV / activation page.
    user_code: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    device_name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // androidtv | roku | appletv | web | other
    client_type: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'other',
    },
    // pending | approved | denied | expired
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'pending',
    },
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    api_token_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Flow B only: the email the device asked to sign in as.
    email_requested: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    link_token_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    expires_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    approved_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  }, {
    sequelize,
    modelName: 'DeviceLogin',
    tableName: 'DeviceLogins',
  });
  return DeviceLogin;
};
