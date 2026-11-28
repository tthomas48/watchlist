const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class List extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      List.hasMany(models.Watchable, { as: 'watchables', foreignKey: 'list_id' });
    }
  }
  List.init({
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    description: DataTypes.STRING,
    position: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    // Provenance for lists converted from a legacy Trakt install (phase 1
    // conversion script); routes use the local `id`.
    trakt_list_id: DataTypes.STRING,
  }, {
    sequelize,
    modelName: 'List',
    tableName: 'Lists',
  });
  return List;
};
