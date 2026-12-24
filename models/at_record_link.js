const {
  Model,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class AtRecordLink extends Model {
    static associate(/* models */) {
      // Links may point at different local tables; no FK association.
    }
  }
  AtRecordLink.init({
    location: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    authorityDid: DataTypes.STRING,
    spaceType: DataTypes.STRING,
    collection: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    rkey: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    uri: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    cid: DataTypes.STRING,
    rev: DataTypes.STRING,
    localTable: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    localId: DataTypes.STRING,
    canonical: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    lastPushedAt: DataTypes.DATE,
    lastPulledAt: DataTypes.DATE,
    syncError: DataTypes.TEXT,
  }, {
    sequelize,
    modelName: 'AtRecordLink',
    tableName: 'AtRecordLinks',
  });
  return AtRecordLink;
};
