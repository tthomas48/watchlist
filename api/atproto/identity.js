const debug = require('debug')('watchlist:atproto:identity');

async function resolveDidIdentity(did) {
  let didDoc = null;
  try {
    if (String(did).startsWith('did:plc:')) {
      const res = await fetch(`https://plc.directory/${encodeURIComponent(did)}`);
      if (res.ok) didDoc = await res.json();
    } else if (String(did).startsWith('did:web:')) {
      const host = did.slice('did:web:'.length).replaceAll(':', '/');
      const res = await fetch(`https://${host}/.well-known/did.json`);
      if (res.ok) didDoc = await res.json();
    }
  } catch (e) {
    debug(`DID resolution failed for ${did}: ${e.message}`);
    return { handle: null, pdsUrl: null };
  }

  if (!didDoc) return { handle: null, pdsUrl: null };

  const aka = Array.isArray(didDoc.alsoKnownAs) ? didDoc.alsoKnownAs : [];
  const at = aka.find((v) => typeof v === 'string' && v.startsWith('at://'));
  const handle = at ? at.slice('at://'.length) : null;
  const services = Array.isArray(didDoc.service) ? didDoc.service : [];
  const pds = services.find((s) => s && (s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer'));
  const pdsUrl = pds && typeof pds.serviceEndpoint === 'string' ? pds.serviceEndpoint : null;
  return { handle, pdsUrl };
}

module.exports = {
  resolveDidIdentity,
};
