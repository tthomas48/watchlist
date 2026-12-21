const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AtprotoIdentity extends Model {
    static associate(models) {
      if (models.Account) {
        AtprotoIdentity.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
      }
    }
  }

  AtprotoIdentity.init({
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    // Canonical identity. Never trust handle for auth decisions.
    did: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // Display/lookup only; resolved from DID/profile, may change.
    handle: DataTypes.STRING,
    pds_url: DataTypes.STRING,
    // Encrypted OAuth session payload (JSON). Never export/log.
    encrypted_session: DataTypes.TEXT,
    // Space-delimited or JSON scopes granted.
    scopes: DataTypes.TEXT,
    claimed_at: DataTypes.DATE,
    last_verified_at: DataTypes.DATE,
    revoked_at: DataTypes.DATE,
  }, {
    sequelize,
    modelName: 'AtprotoIdentity',
    indexes: [
      { unique: true, fields: ['did'] },
      { fields: ['account_id'] },
    ],
  });

  return AtprotoIdentity;
};
