const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AtprotoOAuthClaim extends Model {
    static associate(models) {
      if (models.Account) {
        AtprotoOAuthClaim.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
      }
    }
  }

  AtprotoOAuthClaim.init({
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    did: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    handle: DataTypes.STRING,
    pds_url: DataTypes.STRING,
    encrypted_session: DataTypes.TEXT,
    scopes: DataTypes.TEXT,
    expires_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  }, {
    sequelize,
    modelName: 'AtprotoOAuthClaim',
    indexes: [
      { fields: ['account_id'] },
      { fields: ['did'] },
      { fields: ['expires_at'] },
    ],
  });

  return AtprotoOAuthClaim;
};
