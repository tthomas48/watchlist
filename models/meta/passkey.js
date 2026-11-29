const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Passkey extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      Passkey.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
    }
  }
  Passkey.init({
    id: {
      type: DataTypes.UUID,
      primaryKey: true,
      allowNull: false,
    },
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    // base64url credential id from the authenticator
    credential_id: {
      type: DataTypes.TEXT,
      allowNull: false,
      unique: true,
    },
    // base64url COSE public key
    public_key: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    // Clone-detection counter (WebAuthn spec)
    counter: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
    },
    // JSON array of AuthenticatorTransportFuture values
    transports: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // singleDevice | multiDevice
    device_type: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    backed_up: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    last_used_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    revoked_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  }, {
    sequelize,
    modelName: 'Passkey',
    tableName: 'Passkeys',
  });
  return Passkey;
};
