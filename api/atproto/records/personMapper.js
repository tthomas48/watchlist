/**
 * Map local Person row <-> app.creditsroll.person space record.
 */

const COLLECTION = 'app.creditsroll.person';

function rkeyForPersonId(personId) {
  return `person-${String(personId)}`;
}

function toRecord(person) {
  const now = new Date().toISOString();
  return {
    $type: COLLECTION,
    name: String(person?.name || ''),
    avatar: person?.avatar ? String(person.avatar) : undefined,
    createdAt: person?.createdAt ? new Date(person.createdAt).toISOString() : now,
    updatedAt: now,
  };
}

function fromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    name: record.name == null ? null : String(record.name),
    avatar: record.avatar == null ? null : String(record.avatar),
  };
}

module.exports = {
  COLLECTION,
  rkeyForPersonId,
  toRecord,
  fromRecord,
};
