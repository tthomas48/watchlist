const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AppConfig extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(/* models */) {
      // define association here
    }
  }
  AppConfig.init({
    key: {
      type: DataTypes.STRING,
      allowNull: false,
      primaryKey: true,
    },
    value: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
  }, {
    sequelize,
    modelName: 'AppConfig',
    tableName: 'AppConfig',
  });
  return AppConfig;
};
