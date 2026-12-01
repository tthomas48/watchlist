const {
  Model,
  QueryTypes,
} = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Watchable extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      models.Watchable.hasMany(models.Episode, {
        as: 'episodes', foreignKey: 'watchable_id', onDelete: 'CASCADE', type: DataTypes.INTEGER,
      });
      models.Watchable.belongsToMany(models.Person, {
        through: models.WatchablePerson,
        foreignKey: 'watchableId',
        otherKey: 'personId',
        as: 'recommenders',
      });
    }
  }
  Watchable.init({
    title: DataTypes.STRING,
    sortable_title: DataTypes.STRING,
    // External metadata ids (phase 3 keeps these — search, seasons,
    // posters, rentals): trakt_id, imdb_id, tmdb_id.
    trakt_id: DataTypes.STRING,
    list_id: DataTypes.INTEGER,
    justwatch_id: DataTypes.STRING,
    imdb_id: DataTypes.INTEGER,
    tmdb_id: DataTypes.INTEGER,
    image: DataTypes.STRING,
    media_type: DataTypes.STRING,
    last_played: DataTypes.DATE,
    added_at: DataTypes.DATE,
    comment: DataTypes.TEXT,
    hidden: DataTypes.BOOLEAN,
    web_url: DataTypes.STRING,
    homepage: DataTypes.STRING,
    streaming_service_id: DataTypes.STRING,
    streaming_addon_id: DataTypes.STRING,
    streaming_options_json: DataTypes.TEXT,
    streaming_checked_at: DataTypes.DATE,
    noautoadvance: DataTypes.BOOLEAN,
    overview: DataTypes.TEXT,
    year: DataTypes.INTEGER,
    rogerebert_url: DataTypes.STRING,
    trailer_url: DataTypes.STRING,
    genres: DataTypes.JSON,
    moods: DataTypes.JSON,
    genres_locked: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  }, {
    sequelize,
    modelName: 'Watchable',
  });
  Watchable.beforeCreate(async (user) => {
    // Null-safe: legacy rows can carry NULL titles, and a crash inside the
    // hook would fail the whole conversion.
    user.sortable_title = String(user.title || '').toLowerCase().replace(/^(the|a|an) /, '');
    if (user.added_at == null) {
      user.added_at = new Date();
    }
  });
  Watchable.beforeUpdate(async (user) => {
    user.sortable_title = String(user.title || '').toLowerCase().replace(/^(the|a|an) /, '');
  });
  Watchable.prototype.getNextUnwatchedId = async function getNextUnwatchedId() {
    // The next unwatched episode's LOCAL id — markWatched (phase 2: purely
    // local auto-advance) looks the row up by id. (Historically this
    // selected trakt_id, so the local lookup never matched and the Trakt
    // scrobble was the only effect; the scrobble is gone, so the local
    // write has to work.)
    const nextUnwatched = await sequelize.query('select id from episodes where watchable_id = :id and coalesce(watched, 0) = 0 order by season, episode limit 1;', {
      replacements: { id: this.id },
      type: QueryTypes.SELECT,
    });
    if (nextUnwatched.length === 0) {
      return null;
    }
    return nextUnwatched[0].id;
  };
  return Watchable;
};
