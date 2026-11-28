const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class TraktMetaCache extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(/* models */) {
      // define association here
    }
  }
  TraktMetaCache.init({
    cache_key: {
      type: DataTypes.STRING,
      allowNull: false,
      primaryKey: true,
    },
    payload: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    fetched_at: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  }, {
    sequelize,
    modelName: 'TraktMetaCache',
    tableName: 'TraktMetaCache',
  });
  return TraktMetaCache;
};
