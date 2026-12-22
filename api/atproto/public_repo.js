/**
 * Small XRPC helper for public ATProto repo operations (com.atproto.repo.*)
 * using an existing OAuth session (DPoP-bound fetchHandler).
 */

async function xrpc(session, method, body) {
  const response = await session.fetchHandler(`/xrpc/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!response.ok) {
    const err = new Error(json?.message || json?.error || `XRPC ${method} failed (${response.status})`);
    err.status = response.status;
    err.error = json?.error;
    err.details = json;
    throw err;
  }
  return json;
}

async function getXrpc(session, method, params) {
  const url = `/xrpc/${method}?${new URLSearchParams(params).toString()}`;
  const response = await session.fetchHandler(url, { method: 'GET' });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!response.ok) {
    const err = new Error(json?.message || json?.error || `XRPC ${method} failed (${response.status})`);
    err.status = response.status;
    err.error = json?.error;
    err.details = json;
    throw err;
  }
  return json;
}

async function createRecord(session, {
  repo, collection, record, rkey,
}) {
  const body = { repo, collection, record };
  if (rkey) body.rkey = rkey;
  return xrpc(session, 'com.atproto.repo.createRecord', body);
}

async function putRecord(session, {
  repo, collection, rkey, record,
}) {
  return xrpc(session, 'com.atproto.repo.putRecord', {
    repo, collection, rkey, record,
  });
}

async function deleteRecord(session, { repo, collection, rkey }) {
  return xrpc(session, 'com.atproto.repo.deleteRecord', {
    repo, collection, rkey,
  });
}

async function getRecord(session, { repo, collection, rkey }) {
  try {
    return await getXrpc(session, 'com.atproto.repo.getRecord', {
      repo, collection, rkey,
    });
  } catch (e) {
    if (e.status === 400 || e.error === 'RecordNotFound' || /NotFound/i.test(String(e.message))) {
      return null;
    }
    throw e;
  }
}

async function listRecords(session, {
  repo, collection, limit = 100, cursor,
}) {
  const params = { repo, collection, limit: String(limit) };
  if (cursor) params.cursor = cursor;
  return getXrpc(session, 'com.atproto.repo.listRecords', params);
}

module.exports = {
  xrpc,
  getXrpc,
  createRecord,
  putRecord,
  deleteRecord,
  getRecord,
  listRecords,
};
