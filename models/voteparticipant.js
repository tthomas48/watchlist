const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class VoteParticipant extends Model {
    static associate(models) {
      VoteParticipant.belongsTo(models.VoteSession, { foreignKey: 'vote_session_id', as: 'session' });
      VoteParticipant.hasMany(models.VoteCast, { foreignKey: 'participant_id', as: 'casts' });
    }
  }
  VoteParticipant.init({
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    vote_session_id: DataTypes.UUID,
    display_name: DataTypes.STRING,
    joined_at: DataTypes.DATE,
    // sha256 of the per-participant voting secret (phase 4); presented
    // alongside the id on start/vote so a code holder cannot vote as
    // another participant.
    token_hash: DataTypes.STRING,
  }, {
    sequelize,
    modelName: 'VoteParticipant',
  });
  return VoteParticipant;
};
