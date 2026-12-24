/**
 * Map local WatchablePerson row <-> app.creditsroll.recommendation space record.
 */

const COLLECTION = 'app.creditsroll.recommendation';

function rkeyFor(watchableId, personId) {
  return `rec-${String(watchableId)}-${String(personId)}`;
}

function toRecord({ watchableId, personId, watchableUri, personUri }) {
  const now = new Date().toISOString();
  return {
    $type: COLLECTION,
    personRkey: String(personId),
    subjectUri: String(watchableUri || `watchable:${watchableId}`),
    personUri: personUri ? String(personUri) : undefined,
    createdAt: now,
  };
}

module.exports = {
  COLLECTION,
  rkeyFor,
  toRecord,
};
