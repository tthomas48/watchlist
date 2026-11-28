const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class UserStreamingAccess extends Model {
    static associate(/* models */) {
      // A tenant DB has exactly one owner; the streaming-access profile is a
      // singleton row scoped by the database itself.
    }
  }
  UserStreamingAccess.init({
    country: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'us',
    },
    directServiceIds: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: '[]',
    },
    addonsByHost: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: '{}',
    },
    receiversEnabled: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: '{}',
    },
  }, {
    sequelize,
    modelName: 'UserStreamingAccess',
    tableName: 'UserStreamingAccess',
  });
  return UserStreamingAccess;
};
