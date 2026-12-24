const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AtprotoOAuthState extends Model {
    static associate() {}
  }

  AtprotoOAuthState.init({
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    key: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    value: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    expires_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  }, {
    sequelize,
    modelName: 'AtprotoOAuthState',
    indexes: [
      { unique: true, fields: ['key'] },
      { fields: ['expires_at'] },
    ],
  });

  return AtprotoOAuthState;
};
