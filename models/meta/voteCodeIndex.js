const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class VoteCodeIndex extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      VoteCodeIndex.belongsTo(models.Account, { foreignKey: 'account_id', as: 'account' });
    }
  }
  // Control-plane index so unauthenticated /vote/:code joins can find the
  // host's tenant DB (vote sessions live in per-account SQLite files).
  VoteCodeIndex.init({
    code: {
      type: DataTypes.STRING(8),
      allowNull: false,
      primaryKey: true,
    },
    account_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    vote_session_id: {
      type: DataTypes.STRING(36),
      allowNull: false,
    },
    expires_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  }, {
    sequelize,
    modelName: 'VoteCodeIndex',
    tableName: 'VoteCodeIndex',
  });
  return VoteCodeIndex;
};
