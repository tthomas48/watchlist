const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class EmailToken extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      EmailToken.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
    }
  }
  EmailToken.init({
    // Null for type='device' until the link is redeemed (phase 6): the
    // account is created on click, not when the TV requests the email.
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // sha256 hex of the opaque token handed to the user; the raw value is
    // never stored.
    token_hash: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // 'login' (phase 1) | 'email_change' (phase 1) | 'device' (phase 6)
    type: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'login',
    },
    expires_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    used_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    // Optional per-type payload (e.g. the new address for email_change).
    payload: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
  }, {
    sequelize,
    modelName: 'EmailToken',
  });
  return EmailToken;
};
